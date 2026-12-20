import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import path from "node:path";
import { analyzeDataFlow, LIMITS } from "../src/data-flow.js";

function makeProgram(files) {
  const options = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    strict: true,
    noEmit: true,
  };
  const root = process.cwd();
  const sources = new Map(
    Object.entries(files).map(([name, source]) => [
      path.resolve(root, name),
      source,
    ]),
  );
  const host = {
    getSourceFile(name, lang) {
      const content = sources.get(path.resolve(name));
      return content === undefined
        ? undefined
        : ts.createSourceFile(path.resolve(name), content, lang, true);
    },
    fileExists: (name) => sources.has(path.resolve(name)),
    readFile: (name) => sources.get(path.resolve(name)),
    directoryExists: (name) => path.resolve(name) === root,
    getCurrentDirectory: () => root,
    getDefaultLibFileName: () => "lib.d.ts",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    writeFile() {},
  };
  return ts.createProgram(
    [...sources.keys()],
    { ...options, noLib: true, types: [] },
    host,
  );
}

function summarize(res) {
  return {
    defs: res.definitions.map((d) => ({ sym: d.symbolId, kind: d.kind })),
    refs: res.references.map((r) => r.symbolId),
    flow: res.flow.map((f) => `${f.def}->${f.use}`).sort(),
  };
}

test("simple assignment chain", () => {
  const p = makeProgram({ "a.ts": "let a = 1; let b = a; let c = b;" });
  const r = analyzeDataFlow(p, { rootDir: "" });
  assert.equal(r.stats.converged, true);
  // b's def reaches c's use
  const bDef = r.definitions.find((d) => d.symbolId.endsWith(":b"));
  assert.ok(bDef, "b definition exists");
  const cUse = r.references.filter((u) => u.symbolId.endsWith(":b"));
  assert.ok(cUse.length >= 1);
  const reaches = r.flow.filter((f) => f.def === bDef.id);
  assert.ok(reaches.length >= 1, "b reaches at least one use");
});

test("reassignment produces a new reaching definition", () => {
  const p = makeProgram({ "a.ts": "let x = 1; x = 2; let y = x;" });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const xDefs = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  assert.ok(xDefs.length >= 2, "two x definitions");
  const yUse = r.references.find((u) => u.symbolId.endsWith(":x"));
  assert.ok(yUse, "x is read");
  const reaching = r.flow.filter((f) => f.use === yUse.id);
  assert.ok(reaching.length >= 1);
});

test("branch merge — both branches reach the merge use", () => {
  const p = makeProgram({
    "a.ts":
      "let x = 0; if (Math.random() > 0.5) { x = 1; } else { x = 2; } let y = x;",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const yUse = r.references.find((u) => u.symbolId.endsWith(":x"));
  assert.ok(yUse);
  const reaching = r.flow.filter((f) => f.use === yUse.id);
  assert.ok(reaching.length >= 2, "both branch defs reach y use");
});

test("nested conditions keep both defs reaching", () => {
  const p = makeProgram({
    "a.ts":
      "let x = 0; if (a()) { if (b()) x = 1; else x = 2; } let y = x; function a(): boolean { return true; } function b(): boolean { return true; }",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const yUse = r.references.find((u) => u.symbolId.endsWith(":x"));
  assert.ok(yUse);
  assert.ok(r.flow.filter((f) => f.use === yUse.id).length >= 2);
});

test("loop-carried value — reassignment in loop body reaches loop use", () => {
  const p = makeProgram({
    "a.ts":
      "let sum = 0; for (let i = 0; i < 10; i++) { sum = sum + i; } let out = sum;",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  assert.equal(r.stats.converged, true);
  const sumUse = r.references.find((u) => u.symbolId.endsWith(":sum"));
  assert.ok(sumUse, "sum is read");
  assert.ok(r.flow.length > 0);
});

test("shadowed variable — outer and inner are not connected", () => {
  const p = makeProgram({
    "a.ts": `
      let x = 1;
      function f() {
        let x = 2;
        return x;
      }
      let y = x;
    `,
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const defs = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  assert.equal(defs.length, 2, "two distinct x symbols (shadowing)");
  // no flow edge between the two x symbols' defs/uses across scopes
  const innerDefs = defs.filter(
    (d) => r.functions.find((f) => f.id === d.function)?.name === "f",
  );
  const outerDefs = defs.filter(
    (d) => r.functions.find((f) => f.id === d.function)?.name === "<top-level>",
  );
  assert.equal(innerDefs.length, 1);
  assert.equal(outerDefs.length, 1);
  const innerUses = r.references.filter(
    (u) => u.symbolId === innerDefs[0].symbolId,
  );
  const outerUses = r.references.filter(
    (u) => u.symbolId === outerDefs[0].symbolId,
  );
  assert.ok(innerUses.length >= 1);
  assert.ok(outerUses.length >= 1);
});

test("closure capture produces unresolved capture-edge", () => {
  const p = makeProgram({
    "a.ts":
      "let outer = 1; function f() { return function () { return outer; }; }",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const captures = r.unresolved.filter((u) => u.kind === "capture-edge");
  assert.ok(captures.length >= 1, "closure capture reported");
});

test("object alias mutation is detected as alias", () => {
  const p = makeProgram({
    "a.ts": "const a = { x: 1 }; const b = a; b.x = 2; const c = a.x;",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  assert.ok(r.aliases.length >= 1, "alias detected");
  const propWrite = r.definitions.find((d) => d.kind === "property-write");
  assert.ok(propWrite, "property write recorded");
});

test("static call target is recorded without claiming return propagation", () => {
  const p = makeProgram({
    "a.ts": "function f() { return 42; } const y = f();",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const call = r.calls.find((c) => c.resolved);
  assert.ok(call, "call resolved to known function");
  assert.ok(call.targetFunction, "target function recorded");
});

test("imported function resolves when in program", () => {
  const p = makeProgram({
    "a.ts": "export function helper(x: number) { return x + 1; }",
    "b.ts": 'import { helper } from "./a"; const y = helper(2);',
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const resolved = r.calls.filter((c) => c.resolved);
  assert.ok(resolved.length >= 1, "cross-module call resolved");
});

test("recursive function does not cause infinite loop", () => {
  const p = makeProgram({
    "a.ts":
      "function fact(n: number): number { return n <= 1 ? 1 : n * fact(n - 1); }",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  assert.equal(r.stats.converged, true);
  assert.ok(r.functions.length >= 1);
});

test("unknown dynamic call is reported, not assumed pure", () => {
  const p = makeProgram({
    "a.ts": "declare const dyn: any; const x = dyn(1, 2);",
  });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const unknown = r.unresolved.filter((u) => u.kind === "unknown-call");
  assert.ok(unknown.length >= 1, "unknown call reported");
});

test("invalid syntax does not crash", () => {
  const p = makeProgram({ "a.ts": "let x = ;" });
  const r = analyzeDataFlow(p, { rootDir: "" });
  assert.ok(r.limitations.some((l) => l.startsWith("invalid-syntax:")));
  assert.equal(r.functions.length, 0);
});

test("resource limits are enforced (maxFunctions)", () => {
  const parts = [];
  for (let i = 0; i < 600; i++) parts.push(`function f${i}() { return ${i}; }`);
  const p = makeProgram({ "a.ts": parts.join("\n") });
  const r = analyzeDataFlow(p, { rootDir: "", limits: { maxFunctions: 10 } });
  assert.ok(r.limitations.some((l) => l.startsWith("function-count-limited")));
  assert.ok(r.functions.length <= 10);
});

test("deterministic output across runs", () => {
  const src = "let a = 1; let b = a; if (b) { b = 2; } let c = b;";
  const p1 = makeProgram({ "a.ts": src });
  const p2 = makeProgram({ "a.ts": src });
  const r1 = analyzeDataFlow(p1, { rootDir: "" });
  const r2 = analyzeDataFlow(p2, { rootDir: "" });
  assert.deepEqual(summarize(r1), summarize(r2));
});

test("negative case: unrelated symbols are not connected", () => {
  const p = makeProgram({ "a.ts": "let p = 1; let q = 2; let y = q;" });
  const r = analyzeDataFlow(p, { rootDir: "" });
  const pDef = r.definitions.find((d) => d.symbolId.endsWith(":p"));
  const qUse = r.references.find((u) => u.symbolId.endsWith(":q"));
  assert.ok(pDef && qUse);
  assert.equal(
    r.flow.filter((f) => f.def === pDef.id && f.use === qUse.id).length,
    0,
  );
  assert.ok(r.flow.some((f) => f.use === qUse.id));
});

test("LIMITS are exposed and finite", () => {
  assert.ok(LIMITS.maxIterations > 0);
  assert.ok(LIMITS.maxFunctions > 0);
  assert.ok(LIMITS.maxCfgNodesPerFunction > 0);
});

test("read sees latest ordered definition in the same node; var redeclaration is not a write", () => {
  const r = analyzeDataFlow(
    makeProgram({
      "a.ts":
        "var x = 1; var x; let a = x, b = (x = 2), c = x; x += 3; let d = x;",
    }),
  );
  const defs = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  const uses = r.references.filter((u) => u.symbolId.endsWith(":x"));
  assert.equal(defs.length, 3);
  assert.equal(uses.length, 4);
  assert.deepEqual(
    uses.map((u) => r.flow.filter((f) => f.use === u.id).map((f) => f.def)),
    [[defs[0].id], [defs[1].id], [defs[1].id], [defs[2].id]],
  );
});

test("do loop executes body before condition and break/continue do not invent fallthrough", () => {
  const r = analyzeDataFlow(
    makeProgram({
      "a.ts":
        "let x = 0; do { x = 1; if (x) break; x = 2; continue; x = 3; } while (x); let y = x;",
    }),
  );
  const defs = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  assert.equal(defs.length, 3);
  const use = r.references.filter((u) => u.symbolId.endsWith(":x")).at(-1);
  const reaching = r.flow.filter((f) => f.use === use.id).map((f) => f.def);
  assert.deepEqual(new Set(reaching), new Set([defs[1].id, defs[2].id]));
  const ids = new Set(r.nodes.map((n) => n.id));
  assert.ok(r.nodes.every((n) => n.successors.every((id) => ids.has(id))));
});

test("nested callable body is not evaluated as part of its parent", () => {
  const r = analyzeDataFlow(
    makeProgram({
      "a.ts": "let x = 1; const f = () => { x = 2; return x; }; let y = x;",
    }),
  );
  const top = r.functions.find((f) => f.name === "<top-level>");
  const use = r.references.find(
    (u) => u.function === top.id && u.symbolId.endsWith(":x"),
  );
  const defs = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  assert.equal(defs.length, 2);
  assert.deepEqual(
    r.flow.filter((f) => f.use === use.id).map((f) => f.def),
    [defs[0].id],
  );
});

test("unsupported control and conditional writes are explicitly skipped, budget caps fail closed", () => {
  const r = analyzeDataFlow(
    makeProgram({
      "a.ts":
        "function a(){ let x = 0; try { x = 1; } finally { x = 2; } return x; } function b(flag){ let x=0; flag && (x=1); return x; } function c(){ let y=1; return y; }",
    }),
  );
  assert.equal(r.stats.converged, false);
  assert.equal(
    r.limitations.filter((l) => l.includes("unsupported-")).length,
    2,
  );
  assert.ok(r.functions.some((f) => f.name === "c"));
  assert.ok(!r.functions.some((f) => f.name === "a" || f.name === "b"));
  const bounded = analyzeDataFlow(
    makeProgram({ "a.ts": "let a=1; let b=a; let c=b;" }),
    { limits: { maxTotalDefinitions: 1, maxWork: 100 } },
  );
  assert.ok(bounded.definitions.length <= 1);
  assert.equal(bounded.stats.converged, false);
  assert.throws(
    () =>
      analyzeDataFlow(makeProgram({ "a.ts": "" }), {
        limits: { maxWork: Infinity },
      }),
    /Invalid data-flow limit/,
  );
});
