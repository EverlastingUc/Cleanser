import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_CONFIG as config } from "../src/config.js";
import { projectSymbols } from "../src/symbols.js";
test("project symbols resolve imported aliases, inheritance and shadowed bindings", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-symbol-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "a.ts"),
    "export class Base {}\nexport function read(){return 1}",
  );
  await fs.writeFile(
    path.join(root, "b.ts"),
    'import { Base,read as get } from "./a.js";\nclass Mid extends Base {}\nclass End extends Mid {}\nfunction run(){let value=get();\n{let value=2; console.log(value)}\nreturn value}\nunknown();',
  );
  await fs.writeFile(
    path.join(root, "other.py"),
    "def echo(x):\n    return x\n",
  );
  const report = await projectSymbols({ root, config });
  const find = (name) => report.symbols.find((s) => s.name === name);
  assert.deepEqual(find("End").ancestors, [find("Mid").id, find("Base").id]);
  assert.ok(
    report.calls.some(
      (c) => c.from === find("run").id && c.to === find("read").id,
    ),
  );
  assert.ok(report.calls.some((c) => c.to === null && c.line === 7));
  const values = report.symbols.filter((s) => s.name === "value");
  assert.notEqual(values[0].scope, values[1].scope);
  assert.deepEqual(
    values.map((v) => v.lastReferenceLine),
    [6, 5],
  );
  assert.equal(report.languages[0].symbols[0].name, "echo");
  assert.deepEqual(await projectSymbols({ root, config }), report);
});

test("destructured var bindings use their function scope and let bindings remain block scoped", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-symbol-binding-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "bindings.ts"),
    "export function run({ input }: { input: number }) { if (input) { var { nested: { value } } = { nested: { value: input } }; let [local] = [value]; console.log(local); } return value; }",
  );
  const report = await projectSymbols({ root, config });
  const symbol = (name) => report.symbols.find((entry) => entry.name === name);
  const scope = (name) =>
    report.scopes.find((entry) => entry.id === symbol(name).scope);
  assert.equal(scope("input").kind, "function");
  assert.equal(scope("value").kind, "function");
  assert.equal(scope("local").kind, "block");
});

async function symbolsFixture(t, files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-call-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(files))
    await fs.writeFile(path.join(root, file), source);
  return { root, config };
}

test("project call graph shares cross-file, method, alias, recursive and unknown targets with Mermaid", async (t) => {
  const { renderProjectCallGraph } = await import("../src/symbols.js");
  const options = await symbolsFixture(t, {
    "a.ts":
      "export function repeat(){ repeat(); } export class Worker { run(){ repeat(); } }",
    "b.ts": `import * as api from "./a.js";
 const {repeat: again} = api;
 const alias = again;
 function one(){ two(); again(); alias(); new api.Worker().run(); }
 function two(){ one(); one(); }
 function dynamic(f:any){f(); api[f]();}
 one();`,
  });
  const result = await projectSymbols(options);
  const graph = renderProjectCallGraph(result);
  const id = (name) => result.symbols.find((s) => s.name === name).id;
  const targets = (name) =>
    result.calls
      .filter((c) => c.from === id(name))
      .map((c) => result.symbols[c.to]?.name ?? null);
  assert.deepEqual(targets("repeat"), ["repeat"]);
  assert.deepEqual(targets("one"), [
    "two",
    "repeat",
    "repeat",
    "run",
    "Worker",
  ]);
  assert.deepEqual(targets("run"), ["repeat"]);
  assert.deepEqual(targets("dynamic"), [null, null]);
  assert.deepEqual(targets("two"), ["one", "one"]);
  assert.equal(
    graph.split(`function${id("two")} --> function${id("one")}`).length,
    2,
  );
  assert.ok(graph.includes(`function${id("one")} --> function${id("repeat")}`));
  assert.ok(graph.includes("-.-> unknown"));
  assert.equal(renderProjectCallGraph(await projectSymbols(options)), graph);
  for (const key of [
    "files",
    "bytes",
    "symbols",
    "calls",
    "references",
    "scopes",
  ]) {
    await assert.rejects(
      projectSymbols({ ...options, limits: { [key]: 1 } }),
      new RegExp("limit exceeded: " + key),
    );
  }
  await assert.rejects(
    projectSymbols({ ...options, limits: { symbols: NaN } }),
    /Invalid symbol limit/,
  );
});

test("symbol lifetimes distinguish module and global environments, catch and loop bindings, writes, closures and escapes", async (t) => {
  const options = await symbolsFixture(t, {
    "global.js": "var globalValue = 1;",
    "module.ts": `export function outer({start}:{start:number}){
  let value = start;
  let later;
  later = 3;
  try { for(let i=0;i<3;i++){value+=i;} } catch(error){ const message=error; }
  {let value=9; value++;}
  function inner(){return value;}
  return inner;
}`,
  });
  const { scopes, symbols } = await projectSymbols(options);
  const find = (name) => symbols.find((s) => s.name === name);
  assert.deepEqual(
    scopes.filter((s) => s.kind === "file").map((s) => s.environment),
    ["global", "module"],
  );
  assert.equal(find("globalValue").hoisted, true);
  assert.equal(scopes[find("error").scope].kind, "catch");
  assert.equal(scopes[find("i").scope].loop, true);
  assert.equal(find("later").initialization, null);
  assert.deepEqual(
    find("later").assignments.map((a) => a.line),
    [4],
  );
  assert.equal(find("start").initialization.line, 1);
  const [outer, shadow] = symbols.filter((s) => s.name === "value");
  assert.equal(outer.initialization.line, 2);
  assert.equal(outer.lastReference.line, 7);
  assert.equal(outer.captured, true);
  assert.equal(outer.possibleEscape, true);
  assert.equal(shadow.captured, false);
  assert.deepEqual(
    outer.assignments.map((a) => a.line),
    [5],
  );
  assert.equal(outer.references[0].access, "read-write");
  assert.equal(shadow.lastReference.line, 6);
  assert.equal(shadow.possibleEscape, false);
});

test("symbols workflow exposes bounded data flow with relative locations and resolved call candidates", async (t) => {
  const options = await symbolsFixture(t, {
    "a.ts": "export function read(x:number){ let y=x; return y; }",
    "b.ts": 'import {read} from "./a.js"; const out=read(2);',
  });
  const report = await projectSymbols(options);
  const flow = report.dataFlow;
  assert.ok(flow.flow.length >= 2);
  assert.ok(flow.calls.some((c) => c.resolved && c.location.file === "b.ts"));
  assert.ok(flow.definitions.every((d) => !path.isAbsolute(d.location.file)));
  assert.deepEqual(await projectSymbols(options), report);
});
