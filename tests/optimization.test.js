import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import vm from "node:vm";
import { DEFAULT_CONFIG } from "../src/config.js";
import {
  analyzeProject,
  getSafeQuickFix,
  createSafeFixPlan,
  applySafeFixPlan,
} from "../src/analyzer.js";

async function inspect(source) {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-optimization-"),
  );
  try {
    await fs.writeFile(path.join(root, "sample.ts"), source);
    return await analyzeProject({ root, config: DEFAULT_CONFIG });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
function fix(source, expression) {
  const start = source.indexOf(expression);
  return getSafeQuickFix(
    source,
    "sample.ts",
    "simplify-math-expression",
    start,
    start + expression.length,
  );
}

test("literal math fixes preserve values, negative zero and TypeScript number inference", () => {
  for (const expression of ["2 + 3 * 4", "0 * -1", "2 ** 3", "5 / 2"]) {
    const source = `const value = ${expression}; value;`;
    const edit = fix(source, expression);
    assert.ok(edit, expression);
    const updated =
      source.slice(0, edit.start) + edit.newText + source.slice(edit.end);
    const js = ts.transpile(updated);
    assert.ok(
      Object.is(vm.runInNewContext(js), vm.runInNewContext(source)),
      expression,
    );
  }
  for (const expression of [
    "1 / 0",
    "0 / 0",
    "x + 1",
    '"1" + 2',
    "1 /* keep */ + 2",
    "1n + 2n",
  ]) {
    const source = `const value = ${expression};`;
    assert.equal(fix(source, expression), undefined, expression);
  }
});

test("constant evaluation handles BigInt and rejects throwing or excessive operations", async () => {
  const findings = await inspect(
    "export const a = 2n ** 3n; const b = 1n + 2; const c = 2n ** 99999999n; const d = 1n / 0n;",
  );
  const constants = findings.filter((f) => f.ruleId === "constant-expression");
  assert.equal(constants.length, 1);
  assert.match(constants[0].message, /evaluates to 8/);
});

test("type assertions require identical compiler types", async () => {
  const findings = await inspect(
    "export function f(x: string, y: string | undefined) { return [x as string, y!, y as string, x as unknown]; }",
  );
  assert.equal(
    findings.filter((f) => f.ruleId === "unnecessary-type-assertion").length,
    1,
  );
});

test("constant array predicates are review only, custom receivers excluded", async () => {
  const source =
    "export function f(a: number[], obj: {filter: Function}) { return [a.filter(() => true), a.filter(() => false), obj.filter(() => true), a.map(x => {})]; }";
  const findings = await inspect(source);
  const candidates = findings.filter(
    (f) => f.ruleId === "redundant-array-operation",
  );
  assert.equal(candidates.length, 2);
  for (const finding of candidates) {
    assert.equal(
      getSafeQuickFix(
        source,
        "sample.ts",
        finding.ruleId,
        finding.start,
        finding.end,
      ),
      undefined,
    );
  }
});

test("math findings are stable and stale plans are rejected", async () => {
  const source = "export const n = 2 + 3 * 4;";
  const findings = await inspect(source);
  const plan = createSafeFixPlan(
    source,
    "sample.ts",
    findings.filter((f) => f.ruleId === "simplify-math-expression"),
  );
  assert.equal(plan.fixes.length, 1);
  const updated = applySafeFixPlan(source, plan);
  assert.match(updated, /14 as number/);
  assert.throws(() => applySafeFixPlan(source + "\n", plan));
  assert.equal(
    (await inspect(updated)).filter(
      (f) => f.ruleId === "simplify-math-expression",
    ).length,
    0,
  );
});

test("numeric edits leave enum constant expressions intact", () => {
  assert.equal(fix("const enum E { A = 1 + 2 }", "1 + 2"), undefined);
});
