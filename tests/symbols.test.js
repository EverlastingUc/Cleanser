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
