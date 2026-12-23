import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { DEFAULT_CONFIG } from "../src/config.js";
import {
  analyzeProject,
  getSafeQuickFix,
  createSafeFixPlan,
  applySafeFixPlan,
} from "../src/analyzer.js";

function fixExpression(source, rule, expression) {
  const start = source.indexOf(expression);
  assert.notEqual(start, -1);
  return getSafeQuickFix(
    source,
    "sample.ts",
    rule,
    start,
    start + expression.length,
  );
}

test("strict nullish pairs preserve falsy values and lazy fallback", () => {
  const expression = "x === null || x === void 0 ? fallback() : x";
  const source = `function run(x) { return ${expression}; }`;
  const fix = fixExpression(source, "prefer-nullish-coalescing", expression);
  assert.ok(fix);
  const updated =
    source.slice(0, fix.start) + fix.newText + source.slice(fix.end);
  for (const value of [null, undefined, false, 0, "", 42]) {
    const run = (code) => {
      let calls = 0;
      const result = vm.runInNewContext(code + "; run(value)", {
        value,
        fallback() {
          calls++;
          return "default";
        },
      });
      return [result, calls];
    };
    assert.deepEqual(run(updated), run(source));
  }
});

test("strict nullish pair supports optional element access", () => {
  const expression = "x !== null && x !== void 0 ? x[key()] : void 0";
  const source = `function run(x) { return ${expression}; }`;
  const fix = fixExpression(source, "prefer-optional-chain", expression);
  assert.equal(fix?.newText, "(x?.[key()])");
  assert.equal(
    vm.runInNewContext(
      source.slice(0, fix.start) +
        fix.newText +
        source.slice(fix.end) +
        "; run(null)",
      {
        key() {
          throw Error("unexpected");
        },
      },
    ),
    undefined,
  );
});

test("uncertain conditions and comments remain untouched", () => {
  for (const expression of [
    "get() === null || get() === void 0 ? 1 : get()",
    "x === null ? 1 : x",
    "x === null /* keep */ || x === void 0 ? 1 : x",
    "obj.x === null || obj.x === void 0 ? 1 : obj.x",
  ]) {
    const source = `function run(x) { return ${expression}; }`;
    assert.equal(
      fixExpression(source, "prefer-nullish-coalescing", expression),
      undefined,
    );
  }
});

test("repeated nested checks and adjacent branches require stable bindings", () => {
  const source =
    "function f(x) { if (x) { if (x) { return 1; } else { return 2; } } return 3; }";
  const index = source.lastIndexOf("(x)") + 1;
  const fix = getSafeQuickFix(
    source,
    "sample.ts",
    "repeated-branch-condition",
    index,
    index + 1,
  );
  assert.equal(fix?.newText, "{ return 1; }");
  const updated =
    source.slice(0, fix.start) + fix.newText + source.slice(fix.end);
  for (const x of [false, true, 0, "", null]) {
    assert.equal(
      vm.runInNewContext(source + "; f(x)", { x }),
      vm.runInNewContext(updated + "; f(x)", { x }),
    );
  }
  const unsafe =
    "function f(x) { if (x) {} else if (change()) {} else if (x) {} }";
  const last = unsafe.lastIndexOf("(x)") + 1;
  assert.equal(
    getSafeQuickFix(
      unsafe,
      "sample.ts",
      "repeated-branch-condition",
      last,
      last + 1,
    ),
    undefined,
  );
  const hoisted = "function f(x) { if (x) {} else if (x) { var y; } }";
  const repeated = hoisted.lastIndexOf("(x)") + 1;
  assert.equal(
    getSafeQuickFix(
      hoisted,
      "sample.ts",
      "repeated-branch-condition",
      repeated,
      repeated + 1,
    ),
    undefined,
  );
});

test("analysis reports repeated logical operands and nested conditions without getters", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-conditions-"));
  try {
    const source =
      "export function f(x, obj) { if (x && x) { if (x && x) return 1; } if (obj.x && obj.x) return 2; }";
    await fs.writeFile(path.join(root, "sample.js"), source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.ok(findings.some((f) => f.ruleId === "repeated-branch-condition"));
    assert.ok(
      findings.some((f) => f.ruleId === "redundant-boolean-expression"),
    );
    const expr = "x && x";
    assert.equal(
      fixExpression(source, "redundant-boolean-expression", expr)?.newText,
      "(x)",
    );
    assert.equal(
      fixExpression(source, "redundant-boolean-expression", "obj.x && obj.x"),
      undefined,
    );
    const plan = createSafeFixPlan(source, "sample.js", findings);
    assert.throws(() => applySafeFixPlan(source + "\n", plan));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("nullish fallback preserves arrow function syntax", () => {
  const expression = "x === null || x === void 0 ? () => 42 : x";
  const source = `function run(x) { return ${expression}; }`;
  const fix = fixExpression(source, "prefer-nullish-coalescing", expression);
  assert.ok(fix);
  const updated =
    source.slice(0, fix.start) + fix.newText + source.slice(fix.end);
  assert.equal(vm.runInNewContext(updated + "; run(null)()"), 42);
});
