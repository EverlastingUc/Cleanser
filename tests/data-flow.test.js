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
  const allDefs = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  const defs = allDefs.filter((d) => d.kind !== "hoisted-var");
  const uses = r.references.filter((u) => u.symbolId.endsWith(":x"));
  assert.equal(allDefs.length, 4);
  assert.equal(allDefs.filter((d) => d.kind === "hoisted-var").length, 1);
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

test("budget caps fail closed and invalid limits are rejected", () => {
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

/* ---------------- #107 completion: control flow ---------------- */

function defsOf(r, name) {
  return r.definitions.filter((d) => d.symbolId.endsWith(":" + name));
}
function reachingLines(r, name, useLine, useColumn) {
  const defs = new Map(r.definitions.map((d) => [d.id, d]));
  const uses = r.references.filter(
    (u) =>
      u.symbolId.endsWith(":" + name) &&
      u.location.line === useLine &&
      (useColumn === undefined || u.location.column === useColumn),
  );
  const ids = new Set();
  for (const u of uses)
    for (const f of r.flow)
      if (f.use === u.id) ids.add(defs.get(f.def).location.column);
  return [...ids].sort((x, y) => x - y);
}
const cols = (src, needle) => {
  const out = [];
  let i = -1;
  while ((i = src.indexOf(needle, i + 1)) >= 0) out.push(i + 1);
  return out;
};

test("try/finally: finally always runs so only its write reaches the return", () => {
  const src =
    "function a(){ let x = 0; try { x = 1; } finally { x = 2; } return x; }";
  const r = analyzeDataFlow(makeProgram({ "a.ts": src }));
  assert.equal(r.stats.converged, true);
  assert.deepEqual(
    r.limitations.filter((l) => l.includes("unsupported")),
    [],
  );
  assert.deepEqual(
    reachingLines(r, "x", 1, src.lastIndexOf("x") + 1),
    cols(src, "x = 2"),
  );
});

test("try/catch: catch sees the pre-try and mid-try definitions; catch binding is defined", () => {
  const src =
    "declare function foo(): void; function a(){ let x = 0; try { x = 1; foo(); x = 2; } catch (e) { return [x, e]; } return x; }";
  const r = analyzeDataFlow(makeProgram({ "a.ts": src }));
  const [useInCatch] = r.references.filter(
    (u) =>
      u.symbolId.endsWith(":x") && u.location.offset < src.indexOf("return x"),
  );
  const defs = new Map(r.definitions.map((d) => [d.id, d]));
  const reaching = r.flow
    .filter((f) => f.use === useInCatch.id)
    .map((f) => defs.get(f.def).location.offset)
    .sort((x, y) => x - y);
  assert.deepEqual(reaching, [
    src.indexOf("x = 0"),
    src.indexOf("x = 1"),
    src.indexOf("x = 2"),
  ]);
  assert.ok(r.definitions.some((d) => d.kind === "catch-binding"));
  const e = r.references.find((u) => u.symbolId.endsWith(":e"));
  assert.ok(
    r.flow.some((f) => f.use === e.id),
    "catch binding reaches its use",
  );
});

test("return inside try runs finally; code after the try is not reached by it", () => {
  const src =
    "function a(f: boolean){ let x = 0; try { x = 1; if (f) return x; x = 5; } finally { x = 2; } return x; }";
  const r = analyzeDataFlow(makeProgram({ "a.ts": src }));
  const lastUse = src.lastIndexOf("x") + 1;
  assert.deepEqual(reachingLines(r, "x", 1, lastUse), cols(src, "x = 2"));
  // the returned x inside the try sees only x = 1
  assert.deepEqual(
    reachingLines(r, "x", 1, src.indexOf("return x") + 8),
    cols(src, "x = 1"),
  );
});

test("switch: fallthrough, break, default and no-default merge", () => {
  const withDefault =
    "function c(n:number){ let x=0; switch(n){ case 1: x=1; case 2: x=2; break; case 3: x=3; break; default: x=4;} return x; }";
  const r = analyzeDataFlow(makeProgram({ "a.ts": withDefault }));
  assert.deepEqual(reachingLines(r, "x", 1, withDefault.lastIndexOf("x") + 1), [
    ...cols(withDefault, "x=2"),
    ...cols(withDefault, "x=3"),
    ...cols(withDefault, "x=4"),
  ]); // x=1 is overwritten by fallthrough, x=0 is killed by default
  const noDefault =
    "function c(n:number){ let x=0; switch(n){ case 1: x=1; break; } return x; }";
  const r2 = analyzeDataFlow(makeProgram({ "a.ts": noDefault }));
  assert.deepEqual(reachingLines(r2, "x", 1, noDefault.lastIndexOf("x") + 1), [
    ...cols(noDefault, "x=0"),
    ...cols(noDefault, "x=1"),
  ]);
  const fall =
    "function c(n:number){ let x=0; switch(n){ case 1: x=1; case 2: return x; } return 0; }";
  const r3 = analyzeDataFlow(makeProgram({ "a.ts": fall }));
  assert.deepEqual(reachingLines(r3, "x", 1, fall.indexOf("return x") + 8), [
    ...cols(fall, "x=0"),
    ...cols(fall, "x=1"),
  ]);
});

test("labeled break/continue target the right loop and nothing is invented", () => {
  const src =
    "function d(){ let x=0; outer: for(;;){ for(;;){ x=1; break outer; } x=2; } return x; }";
  const r = analyzeDataFlow(makeProgram({ "a.ts": src }));
  assert.equal(r.stats.converged, true);
  assert.deepEqual(
    reachingLines(r, "x", 1, src.lastIndexOf("x") + 1),
    cols(src, "x=1"),
  );
  const cont =
    "function e(n:number){ let x=0; l: while(n--){ while(n--){ x=1; continue l; } x=2; } return x; }";
  const r2 = analyzeDataFlow(makeProgram({ "a.ts": cont }));
  assert.deepEqual(reachingLines(r2, "x", 1, cont.lastIndexOf("x") + 1), [
    ...cols(cont, "x=0"),
    ...cols(cont, "x=1"),
    ...cols(cont, "x=2"),
  ]);
  const labeledBlock =
    "function f(c:boolean){ let x=0; b: { x=1; if (c) break b; x=2; } return x; }";
  const r3 = analyzeDataFlow(makeProgram({ "a.ts": labeledBlock }));
  assert.deepEqual(
    reachingLines(r3, "x", 1, labeledBlock.lastIndexOf("x") + 1),
    [...cols(labeledBlock, "x=1"), ...cols(labeledBlock, "x=2")],
  );
  const bad = "function g(){ break_missing: for(;;){ break nowhere; } }";
  const r4 = analyzeDataFlow(makeProgram({ "a.ts": bad }));
  assert.equal(r4.stats.converged, false); // syntax error file is skipped, not crashed
});

test("conditional writes never kill earlier definitions", () => {
  for (const [body, writes] of [
    ["f && (x=1);", ["x=1"]],
    ["f || (x=1);", ["x=1"]],
    ["f ? (x=1) : (x=2);", ["x=1", "x=2"]],
    ["x ??= 1;", ["1;"]],
    ["f && (x=1) && (x=2);", ["x=1", "x=2"]],
  ]) {
    const src = `function b(f:boolean){ let x:number|undefined=0; ${body} return x; }`;
    const r = analyzeDataFlow(makeProgram({ "a.ts": src }));
    assert.equal(r.stats.converged, true, body);
    const got = reachingLines(r, "x", 1, src.lastIndexOf("x") + 1);
    assert.ok(
      got.includes(cols(src, "x:number")[0]),
      "initial definition survives: " + body,
    );
    assert.equal(got.length, 1 + writes.length, body);
  }
  // a definite write afterwards does kill
  const killed = "function b(f:boolean){ let x=0; f && (x=1); x=9; return x; }";
  const r = analyzeDataFlow(makeProgram({ "a.ts": killed }));
  assert.deepEqual(
    reachingLines(r, "x", 1, killed.lastIndexOf("x") + 1),
    cols(killed, "x=9"),
  );
  // default parameter / binding defaults are conditional
  const dflt = "let y=0; function p(a = (y = 1)) { return y; }";
  const r2 = analyzeDataFlow(makeProgram({ "a.ts": dflt }));
  assert.equal(
    r2.limitations.filter((l) => l.includes("unsupported")).length,
    0,
  );
});

/* ---------------- #107 completion: interprocedural ---------------- */

const inter = (src) =>
  analyzeDataFlow(makeProgram(typeof src === "string" ? { "a.ts": src } : src));

test("call site: argument uses flow to parameter definitions", () => {
  const r = inter(
    "function id(a:number,b:number){return a;} let p=1; let q=2; const x=id(p,q);",
  );
  const edges = r.interprocedural.argumentEdges;
  assert.deepEqual(
    edges.map((e) => [e.argumentIndex, e.parameterIndex]),
    [
      [0, 0],
      [1, 1],
    ],
  );
  const pUse = r.references.find((u) => u.symbolId.endsWith(":p"));
  assert.deepEqual(edges[0].from, [pUse.id]);
  const aDef = r.definitions.find(
    (d) => d.kind === "parameter" && d.symbolId.endsWith(":a"),
  );
  assert.deepEqual(edges[0].to, [aDef.id]);
  // negative: an argument never flows to a parameter at another position
  assert.ok(!edges.some((e) => e.argumentIndex !== e.parameterIndex));
});

test("return-to-caller edges connect callee returns to the receiving definition", () => {
  const r = inter(
    "function id(a:number){ const t=a; return t; } let p=1; const x=id(p); const y=x;",
  );
  assert.equal(r.interprocedural.returnEdges.length, 1);
  const e = r.interprocedural.returnEdges[0];
  const xDef = r.definitions.find((d) => d.symbolId.endsWith(":x"));
  assert.deepEqual(e.toDefinitions, [xDef.id]);
  const tUse = r.references.find((u) => u.symbolId.endsWith(":t"));
  assert.deepEqual(e.from, [tUse.id]);
});

test("summaries are precise: only parameters that can reach the result propagate", () => {
  const src =
    "function pick(a:number,b:number){return a;} let p=1; let q=2; const x=pick(p,q); const y=x;";
  const r = inter(src);
  const s = r.interprocedural.summaries.find(
    (s) => s.function.includes(":1:1") && s.parametersReachingReturn.length,
  );
  assert.deepEqual(s.parametersReachingReturn, [0]);
  // q must not be a source of x through the call
  const xDef = r.definitions.find((d) => d.symbolId.endsWith(":x"));
  const qUse = r.references.find((u) => u.symbolId.endsWith(":q"));
  const direct = xDef.sources.find((src2) => src2.use === qUse.id);
  assert.ok(direct, "argument use is recorded with its call chain");
  assert.equal(direct.chain.length, 1);
});

test("nested calls compose: f(g(x)) only propagates where both summaries allow", () => {
  const src =
    "function keep(a:number){return a;} function drop(a:number){return 0;} let p=1; const x=keep(keep(p)); const y=keep(drop(p));";
  const r = inter(src);
  const xDef = r.definitions.find((d) => d.symbolId.endsWith(":x"));
  const yDef = r.definitions.find((d) => d.symbolId.endsWith(":y"));
  assert.equal(
    r.interprocedural.returnEdges.filter((e) =>
      e.toDefinitions.includes(xDef.id),
    ).length,
    2,
  );
  // keep(drop(p)): the inner callee's return reaches y, but argument p does not pass drop
  const dropSummary = r.interprocedural.summaries.find(
    (s) =>
      s.parametersReachingReturn.length === 0 &&
      s.scc !== undefined &&
      s.function.includes(":1:"),
  );
  assert.ok(dropSummary);
  assert.ok(
    r.interprocedural.returnEdges.some((e) =>
      e.toDefinitions.includes(yDef.id),
    ),
  );
});

test("recursion and mutual recursion: SCC summaries converge conservatively", () => {
  const r = inter(
    "function f(n:number,m:number):number{ return n<=0?m:g(n-1,m);} function g(n:number,m:number):number{return f(n,m);} const r=f(3,4);",
  );
  assert.equal(r.stats.converged, true);
  const sums = r.interprocedural.summaries.filter((s) => s.recursive);
  assert.equal(sums.length, 2);
  assert.equal(sums[0].scc, sums[1].scc);
  for (const s of sums) assert.deepEqual(s.parametersReachingReturn, [0, 1]);
  const self = inter("function h(n:number):number{ return n ? h(n-1) : 0; }");
  assert.equal(
    self.interprocedural.summaries.find((s) => s.function.endsWith(":1:1"))
      .recursive,
    true,
  );
});

test("callee mutation activates a heap effect at the call site; a read-only callee does not", () => {
  const src =
    "function set(o:{p:number}){o.p=1;} function peek(o:{p:number}){return o.p;} const a={p:0}; const b={p:0}; set(a); peek(b); const x=a.p; const y=b.p;";
  const r = inter(src);
  const effects = r.definitions.filter((d) => d.kind === "call-effect");
  assert.equal(effects.length, 1);
  assert.ok(effects[0].symbolId.includes(":a."));
  const sum = r.interprocedural.summaries;
  assert.ok(sum.some((s) => s.parametersMutated.length === 1));
  const xUse = r.references.find((u) => u.symbolId.endsWith(":a.p"));
  assert.ok(
    r.flow.some(
      (f) => f.use === xUse.id && f.def === effects[0].id && f.via === "heap",
    ),
  );
  const yUse = r.references.find((u) => u.symbolId.endsWith(":b.p"));
  assert.ok(
    !r.flow.some(
      (f) =>
        f.use === yUse.id &&
        r.definitions.find((d) => d.id === f.def).kind === "call-effect",
    ),
  );
});

test("mutation propagates transitively through helper calls", () => {
  const src =
    "function w(o:{p:number}){o.p=1;} function outer(o:{p:number}){w(o);} const a={p:0}; outer(a); const x=a.p;";
  const r = inter(src);
  const mutated = r.interprocedural.summaries.filter(
    (s) => s.parametersMutated.length,
  );
  assert.equal(mutated.length, 2);
  assert.equal(
    r.definitions.filter(
      (d) => d.kind === "call-effect" && d.symbolId.includes(":a."),
    ).length,
    1,
  );
});

test("unknown callees conservatively mutate and retain object arguments", () => {
  const r = inter(
    "declare function ext(o:object):void; const q={p:0}; ext(q); const z=q.p; const n=5; ext(n as any);",
  );
  const eff = r.interprocedural.effects.find(
    (e) => e.kind === "unknown-call-effects",
  );
  assert.ok(eff);
  assert.ok(eff.escapingArguments.some((x) => x.endsWith(":q")));
  const zUse = r.references.find((u) => u.symbolId.endsWith(":q.p"));
  assert.ok(r.flow.some((f) => f.use === zUse.id && f.via === "heap"));
  // primitives never get heap effects
  const prim = inter(
    "declare function ext(o:number):void; let n=5; ext(n); const z=n;",
  );
  assert.equal(
    prim.definitions.filter((d) => d.kind === "call-effect").length,
    0,
  );
});

test("reassignment resets heap paths but mutation does not reset the binding", () => {
  const src = "function f(){ let a={x:1}; a.x=2; a={x:3}; return a.x; }";
  const r = inter(src);
  const use = r.references.find((u) => u.symbolId.endsWith(":a.x"));
  const defs = new Map(r.definitions.map((d) => [d.id, d]));
  const reaching = r.flow
    .filter((f) => f.use === use.id)
    .map((f) => defs.get(f.def));
  assert.equal(reaching.length, 0, "a.x=2 was killed by rebinding a");
  const mut = "function f(){ let a={x:1}; a.x=2; return a; }";
  const r2 = inter(mut);
  const ret = r2.references
    .filter((u) => u.symbolId.endsWith(":a") && !u.baseOfAccess)
    .pop();
  const kinds = r2.flow
    .filter((f) => f.use === ret.id)
    .map((f) => r2.definitions.find((d) => d.id === f.def).kind)
    .sort();
  assert.deepEqual(kinds, ["declaration", "property-write"]);
});

test("alias writes are visible through every may-alias, including field aliases", () => {
  const src =
    "function f(){ const a={x:1,in:{y:1}}; const b=a; b.x=2; const c=a.in; c.y=7; return [a.x, a.in]; }";
  const r = inter(src);
  const ax = r.references.find((u) => u.symbolId.endsWith(":a.x"));
  const defs = new Map(r.definitions.map((d) => [d.id, d]));
  const reaching = r.flow
    .filter((f) => f.use === ax.id)
    .map((f) => defs.get(f.def));
  assert.ok(
    reaching.some((d) => d.viaAlias && d.symbolId.endsWith(":a.x")),
    "write through b reaches a.x",
  );
  assert.ok(r.aliases.some((a) => a.kind === "field"));
  const unrelated = inter(
    "function f(){ const a={x:1}; const b={x:1}; b.x=2; return a.x; }",
  );
  const u2 = unrelated.references.find((u) => u.symbolId.endsWith(":a.x"));
  assert.ok(
    !unrelated.flow.some(
      (f) =>
        f.use === u2.id &&
        unrelated.definitions
          .find((d) => d.id === f.def)
          .symbolId.endsWith(":b.x"),
    ),
  );
});

test("closure capture: captured reads link to every other-function write, not to local ones", () => {
  const r = inter(
    "let c=0; function inc(){c=c+1;} function get(){return c;} inc(); const k=1; function other(){return k;}",
  );
  const cap = r.interprocedural.captureEdges;
  const cDefs = r.definitions.filter(
    (d) =>
      d.symbolId.endsWith(":c") &&
      d.kind !== "property-write" &&
      d.kind !== "capture-effect",
  );
  assert.equal(cDefs.length, 2);
  const callEffects = r.definitions.filter(
    (d) => d.symbolId.endsWith(":c") && d.kind === "capture-effect",
  );
  assert.equal(callEffects.length, 1);
  assert.ok(
    r.interprocedural.effects.some(
      (e) =>
        e.kind === "capture-write" &&
        e.to === callEffects[0].id &&
        cDefs.some((d) => d.id === e.from),
    ),
  );
  const getUse = r.references.find(
    (u) =>
      u.symbolId.endsWith(":c") &&
      u.function.includes(
        ":1:" + (1 + "let c=0; function inc(){c=c+1;} ".length),
      ),
  );
  const toGet = cap
    .filter((e) => e.to === getUse.id)
    .map((e) => e.from)
    .sort();
  assert.deepEqual(toGet, cDefs.map((d) => d.id).sort());
  assert.ok(cap.every((e) => e.fromFunction !== e.toFunction));
  assert.ok(
    cap.some((e) => e.to !== getUse.id),
    "inc's own read sees the top-level definition",
  );
});

test("import aliases resolve to the exported binding (renamed, default, namespace)", () => {
  const files = {
    "a.ts":
      "export let counter=0; export function bump(){counter=counter+1;} export default 5; export const k = 1;",
    "b.ts":
      'import {counter as c} from "./a"; import * as ns from "./a"; const v=c; const w=ns.k;',
  };
  const r = inter(files);
  const cUse = r.references.find(
    (u) => u.importedFrom && u.symbolId.endsWith(":counter"),
  );
  assert.ok(cUse, "renamed import resolves to the exported symbol");
  const edges = r.interprocedural.captureEdges.filter((e) => e.to === cUse.id);
  assert.equal(edges.length, 2);
  assert.ok(edges.every((e) => e.kind === "import"));
  // negative: an unrelated local named like the import is not connected
  const neg = inter({
    "a.ts": "export let counter=0;",
    "b.ts":
      'import {counter} from "./a"; function f(){ let counter=1; return counter; }',
  });
  const local = neg.references.find(
    (u) =>
      u.function.includes("b.ts") &&
      !u.importedFrom &&
      u.symbolId.includes("b.ts"),
  );
  assert.ok(local);
  assert.ok(!neg.interprocedural.captureEdges.some((e) => e.to === local.id));
});

test("rest and spread arguments map conservatively", () => {
  const r = inter(
    "function sum(...xs:number[]){return xs;} let a=1; let b=2; const s=sum(a,b); const arr=[a]; const t=sum(...arr);",
  );
  const e = r.interprocedural.argumentEdges;
  assert.ok(e.filter((x) => !x.spread).every((x) => x.parameterIndex === 0));
  assert.ok(e.some((x) => x.spread));
});

test("interprocedural output is deterministic and bounded", () => {
  const src =
    "function id(a:number){return a;} let p=1; const x=id(p); const y=id(x);";
  const a = JSON.stringify(inter(src));
  const b = JSON.stringify(inter(src));
  assert.equal(a, b);
  const bounded = analyzeDataFlow(makeProgram({ "a.ts": src }), {
    limits: { maxInterproceduralEdges: 1 },
  });
  assert.ok(
    bounded.interprocedural.argumentEdges.length +
      bounded.interprocedural.returnEdges.length +
      bounded.interprocedural.captureEdges.length <=
      1,
  );
  assert.ok(bounded.limitations.includes("interprocedural-edge-limit"));
  assert.throws(
    () =>
      analyzeDataFlow(makeProgram({ "a.ts": "" }), {
        limits: { maxSummaryRounds: 0 },
      }),
    /Invalid data-flow limit/,
  );
});

test("graph endpoints are valid: every edge references an existing node, definition or use", () => {
  const r = inter(
    "function id(a:number){return a;} let g=0; function bump(){g=g+1;} let p=1; const x=id(p); bump(); try { g = x; } catch (e) { g = 0; } finally { p = 2; } switch (x) { case 1: p = 3; default: p = 4; }",
  );
  const defs = new Set(r.definitions.map((d) => d.id));
  const uses = new Set(r.references.map((u) => u.id));
  const nodes = new Set(r.nodes.map((n) => n.id));
  for (const n of r.nodes)
    for (const s of n.successors) assert.ok(nodes.has(s), s);
  for (const f of r.flow) assert.ok(defs.has(f.def) && uses.has(f.use));
  for (const e of r.interprocedural.argumentEdges) {
    for (const u of e.from) assert.ok(uses.has(u));
    for (const d of e.to) assert.ok(defs.has(d));
  }
  for (const e of r.interprocedural.returnEdges) {
    for (const u of e.from) assert.ok(uses.has(u));
    for (const d of e.toDefinitions) assert.ok(defs.has(d));
    for (const n of e.toReturns) assert.ok(nodes.has(n));
  }
  for (const e of r.interprocedural.captureEdges)
    assert.ok(defs.has(e.from) && uses.has(e.to));
  for (const e of r.interprocedural.effects)
    if (e.kind === "capture-write")
      assert.ok(defs.has(e.from) && defs.has(e.to));
  for (const e of r.interprocedural.returnEdges)
    for (const u of e.capturedInputs ?? []) assert.ok(uses.has(u));
});

test("negative disconnection: unrelated functions and symbols stay disconnected", () => {
  const r = inter(
    "function a(x:number){return x;} function b(y:number){return y;} let p=1; let q=2; const r1=a(p); const r2=b(q);",
  );
  const pUse = r.references.find((u) => u.symbolId.endsWith(":p"));
  const bParam = r.definitions.find(
    (d) => d.kind === "parameter" && d.symbolId.endsWith(":y"),
  );
  assert.ok(
    !r.interprocedural.argumentEdges.some(
      (e) => e.from.includes(pUse.id) && e.to.includes(bParam.id),
    ),
  );
  const r1 = r.definitions.find((d) => d.symbolId.endsWith(":r1"));
  const qUse = r.references.find((u) => u.symbolId.endsWith(":q"));
  assert.ok(
    !r.interprocedural.returnEdges.some(
      (e) => e.toDefinitions.includes(r1.id) && e.from.includes(qUse.id),
    ),
  );
});

test("call effects on aliased objects propagate to every alias without crashing", () => {
  const src =
    "declare function ext(o: object): void; function f(){ const a={p:1}; const b=a; ext(b); return a.p; }";
  const r = inter(src);
  const copies = r.definitions.filter((d) => d.viaAlias);
  assert.ok(copies.length >= 1, "effect copied onto the alias");
  const use = r.references.find((u) => u.symbolId.endsWith(":a.p"));
  const kinds = r.flow
    .filter((f) => f.use === use.id)
    .map((f) => r.definitions.find((d) => d.id === f.def).kind);
  assert.ok(
    kinds.includes("call-effect"),
    "unknown call may change a.p through b",
  );
  // resolved non-mutating callee: the alias copy stays inactive
  const quiet = inter(
    "function peek(o:{p:number}){return o.p;} function f(){ const a={p:1}; const b=a; peek(b); return a.p; }",
  );
  assert.equal(
    quiet.definitions.filter((d) => d.kind === "call-effect").length,
    0,
  );
  // resolved mutating callee: active on both names
  const loud = inter(
    "function poke(o:{p:number}){o.p=2;} function f(){ const a={p:1}; const b=a; poke(b); return a.p; }",
  );
  assert.equal(
    loud.definitions.filter((d) => d.kind === "call-effect").length,
    2,
  );
});

function summaryOf(result, name) {
  const fn = result.functions.find((f) => f.name === name);
  assert.ok(fn, name);
  return result.interprocedural.summaries.find((s) => s.function === fn.id);
}

test("defaults depend on earlier parameters and default side effects are not parameter definitions", () => {
  const r = inter(
    "let g=0; function f(a:number,b=a,c=(g=1)){return b;} let x=1; f(x);",
  );
  assert.deepEqual(summaryOf(r, "f").parametersReachingReturn, [0, 1]);
  const r2 = inter("let g=0; function f(a=(g=1)){return a;} let x=2; f(x);");
  const edge = r2.interprocedural.argumentEdges[0];
  assert.deepEqual(
    edge.to.map((id) => r2.definitions.find((d) => d.id === id).kind),
    ["parameter"],
  );
});

test("spread and arguments after spread map to every feasible parameter position", () => {
  const r = inter(
    "function f(a:number,b:number,c:number){return c;} function invoke(xs:number[],tail:number){return f(...xs,tail);} ",
  );
  assert.deepEqual(
    r.interprocedural.argumentEdges.map((e) => [
      e.argumentIndex,
      e.parameterIndex,
    ]),
    [
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 0],
      [1, 1],
      [1, 2],
    ],
  );
  assert.deepEqual(summaryOf(r, "invoke").parametersReachingReturn, [0, 1]);
});

test("spread expansion honors the exact edge cap and call ids stay unique", () => {
  const r = analyzeDataFlow(
    makeProgram({
      "a.ts":
        "function f(a:number,b:number,c:number){return a;} let xs=[1]; f(...xs);",
    }),
    { limits: { maxInterproceduralEdges: 1 } },
  );
  assert.equal(r.interprocedural.argumentEdges.length, 1);
  assert.equal(r.stats.converged, false);
  const chained = inter(
    "function factory(){return (n:number)=>n;} let p=1; const q=factory()(p);",
  );
  assert.equal(
    new Set(chained.calls.map((c) => c.id)).size,
    chained.calls.length,
  );
  const bounded = analyzeDataFlow(
    makeProgram({
      "a.ts":
        "function f(a:number){return a;} let p=1; const a=f(p); const b=f(p);",
    }),
    { limits: { maxCalls: 1 } },
  );
  assert.equal(bounded.stats.converged, false);
  const ids = new Set(bounded.calls.map((c) => c.id));
  for (const e of [
    ...bounded.interprocedural.argumentEdges,
    ...bounded.interprocedural.returnEdges,
    ...bounded.interprocedural.effects,
  ])
    assert.ok(ids.has(e.call));
});

test("a field alias mutation reaches its containing field and an alias made after a write sees that write", () => {
  const r = inter(
    "function f(){const a={p:{x:1}}; a.p={x:2}; const b=a; const c=a.p; c.x=3; return [b.p,a.p];}",
  );
  const write = r.definitions.find(
    (d) =>
      d.kind === "property-write" && d.symbolId.endsWith(":a.p") && !d.viaAlias,
  );
  const bRead = r.references.find((u) => u.symbolId.endsWith(":b.p"));
  assert.ok(r.flow.some((e) => e.def === write.id && e.use === bRead.id));
  const cWrite = r.definitions.find(
    (d) =>
      d.kind === "property-write" && d.symbolId.endsWith(":c.x") && !d.viaAlias,
  );
  const aRead = r.references.filter((u) => u.symbolId.endsWith(":a.p")).at(-1);
  assert.ok(
    r.flow.some(
      (e) =>
        e.use === aRead.id &&
        r.definitions.find((d) => d.id === e.def).location.offset ===
          cWrite.location.offset,
    ),
  );
});

test("unknown method receivers and deletion are conservative heap writes", () => {
  const r = inter(
    "function f(o:{p?:number,m:()=>void}){delete o.p; o.m(); return o.p;}",
  );
  const last = r.references.filter((u) => u.symbolId.endsWith(":o.p")).at(-1);
  const defs = r.flow
    .filter((e) => e.use === last.id)
    .map((e) => r.definitions.find((d) => d.id === e.def));
  assert.ok(defs.some((d) => d.kind === "property-write"));
  assert.ok(defs.some((d) => d.kind === "call-effect"));
  assert.deepEqual(summaryOf(r, "f").parametersMutated, [0]);
});

test("switch case tests may be skipped and cannot kill earlier definitions", () => {
  const src =
    "function f(n:number){let x=0; switch(n){case 0: break; case (x=1): break;} return x;}";
  const r = inter(src);
  assert.deepEqual(reachingLines(r, "x", 1, src.lastIndexOf("x") + 1), [
    ...cols(src, "x=0"),
    ...cols(src, "x=1"),
  ]);
});

test("call targets are based on immutable bindings and namespace imports rather than a compatible type", () => {
  const r = inter({
    "a.ts":
      "export function id(x:number){return x;} export function drop(x:number){return 0;}",
    "b.ts":
      'import * as ns from "./a"; import {id as original, drop} from "./a"; const alias=original; let mutable=original; mutable=drop; let p=1; const a=alias(p); const b=ns.id(p); const c=mutable(p); function f(cb:typeof original){return cb(p);}',
  });
  const calls = r.calls.map((c) => [c.location.file, c.resolved]);
  assert.deepEqual(calls, [
    ["b.ts", true],
    ["b.ts", true],
    ["b.ts", false],
    ["b.ts", false],
  ]);
  const ret = r.interprocedural.returnEdges;
  assert.equal(ret.length, 2);
  assert.notEqual(ret[0].call, ret[1].call);
  assert.ok(
    ret.every(
      (e) =>
        e.toDefinitions.length === 1 &&
        e.returnArgumentIndices.length === 1 &&
        e.returnArgumentIndices[0] === 0,
    ),
  );
  assert.notEqual(ret[0].toDefinitions[0], ret[1].toDefinitions[0]);
});

test("closure and import property writes reach matching captured field reads without merging shadowed bindings", () => {
  const r = inter({
    "a.ts":
      "export const o={p:0,q:0}; export function write(){o.p=1;} function other(){const o={p:3};return o.p;}",
    "b.ts":
      'import {o as imported} from "./a"; function read(){return [imported.p,imported.q];}',
  });
  const write = r.definitions.find(
    (d) => d.kind === "property-write" && d.symbolId.endsWith(":o.p"),
  );
  const read = r.references.find(
    (u) => u.importedFrom && u.symbolId.endsWith(":o.p"),
  );
  const unrelated = r.references.filter(
    (u) =>
      u.symbolId.endsWith(":o.q") ||
      (u.symbolId.endsWith(":o.p") && !u.importedFrom),
  );
  assert.ok(
    r.interprocedural.captureEdges.some(
      (e) =>
        e.from === write.id &&
        e.to === read.id &&
        e.kind === "import" &&
        e.via === "heap",
    ),
  );
  assert.ok(
    !r.interprocedural.captureEdges.some(
      (e) => e.from === write.id && unrelated.some((u) => u.id === e.to),
    ),
  );
});

test("return of a literal has a return-node endpoint and summary budget exhaustion is explicit", () => {
  const r = inter("function constant(){return 42;} const x=constant();");
  const edge = r.interprocedural.returnEdges[0];
  assert.deepEqual(edge.from, []);
  assert.equal(edge.fromReturns.length, 1);
  assert.ok(
    r.nodes.some((n) => n.id === edge.fromReturns[0] && n.kind === "return"),
  );
  const limited = analyzeDataFlow(
    makeProgram({
      "a.ts":
        "function a(p:number){return b(p);} function b(p:number){return p;} const x=a(1);",
    }),
    { limits: { maxSummaryRounds: 1 } },
  );
  assert.equal(limited.stats.converged, false);
  assert.equal(limited.interprocedural.converged, false);
  assert.ok(
    limited.limitations.includes("interprocedural-summaries-did-not-converge"),
  );
});

test("literal and nested call arguments retain call-site endpoints without invented reads", () => {
  const r = inter(
    "function constant(){return 42;} function id(x:number){return x;} const a=id(constant()); const b=id(7);",
  );
  const edges = r.interprocedural.argumentEdges;
  assert.equal(edges.length, 2);
  const constant = r.calls.find(
    (c) =>
      c.targetFunction === r.functions.find((f) => f.name === "constant").id,
  );
  assert.deepEqual(edges[0].fromCalls, [constant.id]);
  assert.deepEqual(edges[1].from, []);
  assert.deepEqual(edges[1].fromCalls, []);
  assert.notEqual(edges[0].call, edges[1].call);
  assert.equal(edges[1].argumentLocation.file, "a.ts");
});

test("accessor effects are marked incomplete, and a literal return does not inherit an unrelated closure capture", () => {
  const r = inter(
    "function f(o:number){function nested(){return o;} return 42;}",
  );
  assert.deepEqual(summaryOf(r, "f").parametersReachingReturn, []);
  const accessor = inter("const o={get p(){return 1;}}; const v=o.p;");
  assert.equal(accessor.stats.converged, false);
  assert.ok(
    accessor.limitations.some((l) =>
      l.startsWith("accessor-effects-not-modeled"),
    ),
  );
});

test("nested property paths distinguish siblings and quoted dotted keys", () => {
  const r = inter(
    'function f(){const o={a:{x:0,y:0},"a.x":0}; o.a.x=1; o["a.x"]=2; return [o.a.x,o.a.y,o["a.x"]];}',
  );
  const exact = r.references.filter(
    (u) => u.kind === "property-read" && u.propertyPath?.length === 2,
  );
  const x = exact.find((u) => u.propertyPath.join(".") === "a.x");
  const y = exact.find((u) => u.propertyPath.join(".") === "a.y");
  const quoted = r.references.find(
    (u) => u.propertyPath?.length === 1 && u.propertyPath[0] === "a.x",
  );
  assert.ok(x && y && quoted);
  const writes = (use) =>
    r.flow
      .filter((e) => e.use === use.id)
      .map((e) => r.definitions.find((d) => d.id === e.def))
      .filter((d) => d.kind === "property-write");
  assert.deepEqual(
    writes(x).map((d) => d.propertyPath),
    [["a", "x"]],
  );
  assert.deepEqual(writes(y), []);
  assert.deepEqual(
    writes(quoted).map((d) => d.propertyPath),
    [["a.x"]],
  );
});

test("flow-sensitive aliases survive source rebinding without contaminating new objects", () => {
  const r = inter(
    "function f(){let a={x:0}; const b=a; const c=a; a.x=1; a={x:2}; b.x=3; return [a.x,c.x];}",
  );
  const a = r.references.filter((u) => u.symbolId.endsWith(":a.x")).at(-1);
  const c = r.references.filter((u) => u.symbolId.endsWith(":c.x")).at(-1);
  const writes = (use) =>
    r.flow
      .filter((e) => e.use === use.id)
      .map((e) => r.definitions.find((d) => d.id === e.def))
      .filter((d) => d.kind === "property-write");
  assert.deepEqual(writes(a), []);
  assert.ok(
    writes(c).some(
      (d) =>
        d.location.offset ===
        r.definitions.find((d) => d.symbolId.endsWith(":b.x") && !d.viaAlias)
          .location.offset,
    ),
  );
});

test("field replacement separates an existing nested alias from the replacement", () => {
  const r = inter(
    "function f(){const a={p:{x:0}}; const b=a.p; b.x=1; a.p={x:2}; b.x=3; return [a.p.x,b.x];}",
  );
  const a = r.references
    .filter((u) => u.propertyPath?.join(".") === "p.x")
    .at(-1);
  const b = r.references.filter((u) => u.symbolId.endsWith(":b.x")).at(-1);
  const writes = (use) =>
    r.flow
      .filter((e) => e.use === use.id)
      .map((e) => r.definitions.find((d) => d.id === e.def))
      .filter((d) => d.kind === "property-write");
  assert.ok(a && b);
  assert.ok(
    !writes(a).some(
      (d) =>
        d.location.offset ===
        r.definitions.find((d) => d.symbolId.endsWith(":b.x") && !d.viaAlias)
          .location.offset,
    ),
  );
  assert.ok(writes(b).some((d) => d.symbolId.endsWith(":b.x")));
});

test("namespace destructuring resolves immutable imported callable aliases", () => {
  const r = inter({
    "a.ts": "export function pick(x:number){return x;}",
    "b.ts":
      'import * as ns from "./a"; const {pick: take}=ns; let p=1; const y=take(p);',
  });
  assert.equal(r.calls.filter((c) => c.resolved).length, 1);
  assert.deepEqual(r.interprocedural.returnEdges[0].returnArgumentIndices, [0]);
});

test("old field aliases retain writes across replacement and conditional replacements preserve both possibilities", () => {
  const r = inter(
    "function f(flag:boolean){const a={p:{x:0}}; const b=a.p; b.x=1; if(flag) a.p={x:2}; return [a.p.x,b.x];}",
  );
  const write = r.definitions.find(
    (d) => d.symbolId.endsWith(":b.x") && !d.viaAlias,
  );
  const a = r.references.find((u) => u.propertyPath?.join(".") === "p.x");
  const b = r.references.filter((u) => u.symbolId.endsWith(":b.x")).at(-1);
  assert.ok(r.flow.some((e) => e.def === write.id && e.use === a.id));
  assert.ok(r.flow.some((e) => e.def === write.id && e.use === b.id));
  const definite = inter(
    "function f(){const a={p:{x:0}}; const b=a.p; b.x=1; a.p={x:2}; return b.x;}",
  );
  const old = definite.definitions.find(
    (d) => d.symbolId.endsWith(":b.x") && !d.viaAlias,
  );
  const read = definite.references.find((u) => u.symbolId.endsWith(":b.x"));
  assert.ok(definite.flow.some((e) => e.def === old.id && e.use === read.id));
});

test("parameter rebinding is not mutation of the caller's object", () => {
  const r = inter(
    "function f(o:{x:number}){o={x:0}; o.x=1;} const obj={x:2}; f(obj); const x=obj.x;",
  );
  assert.deepEqual(summaryOf(r, "f").parametersMutated, []);
  assert.equal(r.definitions.filter((d) => d.kind === "call-effect").length, 0);
});

test("known closure writes reach caller reads only at their call sites", () => {
  const r = inter(
    "let x=0; function change(){x=1;} function wrapper(){change();} const before=x; wrapper(); const after=x;",
  );
  const reads = r.references.filter(
    (u) => u.symbolId.endsWith(":x") && !u.captureCall && !u.external,
  );
  const effects = r.definitions.filter(
    (d) => d.kind === "capture-effect" && !d.external,
  );
  assert.equal(reads.length, 2);
  assert.equal(effects.length, 1);
  assert.ok(
    !r.flow.some((e) => e.def === effects[0].id && e.use === reads[0].id),
  );
  assert.ok(
    r.flow.some((e) => e.def === effects[0].id && e.use === reads[1].id),
  );
  assert.ok(
    r.interprocedural.effects.some(
      (e) => e.kind === "capture-write" && e.to === effects[0].id,
    ),
  );
});

test("closure return dependencies follow actual captured reads, not unrelated closures", () => {
  const r = inter(
    "function f(p:number,q:number){function nested(){return p;} return q;} function g(p:number,q:number){function nested(){return p;} return nested();} function h(p:number){let x=0; function set(){x=p;} set(); return x;}",
  );
  assert.deepEqual(summaryOf(r, "f").parametersReachingReturn, [1]);
  assert.deepEqual(summaryOf(r, "g").parametersReachingReturn, [0]);
  assert.deepEqual(summaryOf(r, "h").parametersReachingReturn, [0]);
});

test("var hoisting models pre-initializer reads and distinguishes loop-scoped let", () => {
  const code =
    "function f(){const pre=x; if (false){var x=2;} const post=x; let i=9; for(let i=0;i<2;i++){const inside=i;} return i;}";
  const r = inter(code);
  const x = r.definitions.filter((d) => d.symbolId.endsWith(":x"));
  const pre = r.references.find((u) => u.symbolId.endsWith(":x"));
  const initial = x.find((d) => d.kind === "hoisted-var");
  assert.ok(initial);
  assert.equal(code.slice(pre.location.offset, pre.location.offset + 1), "x");
  assert.deepEqual(
    r.flow.filter((e) => e.use === pre.id).map((e) => e.def),
    [initial.id],
  );
  const i = r.references.filter((u) => u.symbolId.endsWith(":i")).at(-1);
  const inside = r.references.filter(
    (u) => u.symbolId.endsWith(":i") && u.id !== i.id,
  );
  assert.ok(inside.every((u) => u.symbolId !== i.symbolId));
  assert.ok(
    r.flow
      .filter((e) => e.use === i.id)
      .every(
        (e) =>
          r.definitions.find((d) => d.id === e.def).symbolId === i.symbolId,
      ),
  );
});

test("computed heap keys conservatively overlap every sibling, with explicit heap budget failure", () => {
  const r = inter(
    "function f(k:string){const a={x:0,y:0}; a[k]=2; return [a.x,a.y];}",
  );
  const write = r.definitions.find((d) => d.kind === "property-write");
  assert.deepEqual(write.propertyPath, [null]);
  for (const u of r.references.filter((u) => u.kind === "property-read"))
    assert.ok(r.flow.some((e) => e.def === write.id && e.use === u.id));
  const limited = analyzeDataFlow(
    makeProgram({ "a.ts": "const a={x:0}; a.x=1; const b=a.x;" }),
    { limits: { maxHeapFacts: 1 } },
  );
  assert.equal(limited.stats.converged, false);
  assert.ok(limited.limitations.some((l) => l.startsWith("did-not-converge")));
});

test("detected accessor access conservatively mutates the receiver", () => {
  const r = inter(
    "const a={x:0,get p(){return 1;}}; const b=a.p; const c=a.x;",
  );
  const effect = r.definitions.find((d) => d.kind === "accessor-effect");
  const read = r.references.find((u) => u.symbolId.endsWith(":a.x"));
  assert.ok(effect && read);
  assert.ok(r.flow.some((e) => e.def === effect.id && e.use === read.id));
  assert.equal(r.stats.converged, false);
});

test("conditional object aliases may refer to either allocation after a join", () => {
  const r = inter(
    "function f(c:boolean){const a={x:0},b={x:0},z={x:0}; const q=c?a:b; q.x=1; return [a.x,b.x,z.x];}",
  );
  const write = r.definitions.find(
    (d) => d.symbolId.endsWith(":q.x") && !d.viaAlias,
  );
  assert.ok(write);
  for (const name of ["a", "b", "z"]) {
    const use = r.references.find((u) =>
      u.symbolId.endsWith(":" + name + ".x"),
    );
    assert.equal(
      r.flow.some((e) => e.def === write.id && e.use === use.id),
      name !== "z",
    );
  }
});

test("immutable destructuring of a direct object literal resolves its callable", () => {
  const r = inter(
    "function id(x:number){return x;} const {fn:alias}={fn:id}; const out=alias(2);",
  );
  assert.equal(r.calls.length, 1);
  assert.equal(
    r.calls[0].targetFunction,
    r.functions.find((f) => f.name === "id").id,
  );
  assert.equal(r.interprocedural.argumentEdges.length, 1);
});

test("transitive captured heap effects distinguish read-only and mutating callees", () => {
  const r = inter(
    "const a={x:0}; function read(p:{x:number}){return p.x;} function mutate(p:{x:number}){p.x=3;} function f(){read(a);} function g(){mutate(a);} f(); const before=a.x; g(); const after=a.x;",
  );
  const effects = r.definitions.filter(
    (d) =>
      d.kind === "capture-effect" && !d.external && d.symbolId.includes(":a."),
  );
  assert.equal(effects.length, 1);
  const reads = r.references.filter(
    (u) => u.kind === "property-read" && u.symbolId.endsWith(":a.x"),
  );
  assert.equal(reads.length, 2);
  assert.ok(
    !r.flow.some((e) => e.def === effects[0].id && e.use === reads[0].id),
  );
  assert.ok(
    r.flow.some((e) => e.def === effects[0].id && e.use === reads[1].id),
  );
});
