import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyzeProject } from "../src/analyzer.js";
import { DEFAULT_CONFIG } from "../src/config.js";

async function findingsFor(files, config = DEFAULT_CONFIG) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-jsdoc-"));
  try {
    for (const [name, source] of Object.entries(files))
      await fs.writeFile(path.join(root, name), source);
    return (await analyzeProject({ root, config })).filter(
      (finding) => finding.ruleId === "invalid-jsdoc",
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("reports malformed JSDoc types in JS and TS with locations", async () => {
  const findings = await findingsFor({
    "a.js": "/** @param {string value */\nfunction f(value) {}",
    "b.ts": "/** @param {string value */\nfunction f(value: string) {}",
  });
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map((f) => f.filePath).sort(), ["a.js", "b.ts"]);
  assert.ok(
    findings.every(
      (f) => f.line === 1 && f.column > 1 && f.message.includes("}"),
    ),
  );
});

test("reports duplicate singleton tags and mismatched or repeated parameters", async () => {
  const findings = await findingsFor({
    "a.js": [
      "/**",
      " * @param {string} value",
      " * @param {string} value repeated",
      " * @param {number} missing",
      " * @returns {string} first",
      " * @returns {number} second",
      " */",
      "function f(value) { return value; }",
    ].join("\n"),
  });
  assert.equal(findings.length, 3);
  assert.ok(findings.some((f) => f.message.includes("Duplicate @param")));
  assert.ok(findings.some((f) => f.message.includes("missing")));
  assert.ok(findings.some((f) => f.message.includes("already specified")));
});

test("accepts optional, dotted, destructured, custom and repeated throw tags", async () => {
  const findings = await findingsFor({
    "a.js": [
      "/**",
      " * Read a value.",
      " * @param {object} options",
      " * @param {string} [options.name=sample]",
      " * @param {number} [count=1]",
      " * @throws {Error} on failure",
      " * @throws {TypeError} on invalid input",
      " * @customTag arbitrary extension",
      " * @returns {string} result",
      " */",
      "function read({ name }, count = 1) { return name; }",
    ].join("\n"),
  });
  assert.deepEqual(findings, []);
});

test("checks arrow and non-exported functions without flagging unrelated comments", async () => {
  const findings = await findingsFor({
    "a.ts": [
      "/** @param wrong input */",
      "const f = (actual: string) => actual;",
      "// @param notJSDoc",
      "const n = 1;",
      "/** @param x input */",
      "function g(x: string) { return x; }",
    ].join("\n"),
  });
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /wrong/);
});

test("respects rule severity and disabled policy", async () => {
  const files = { "a.js": "/** @param wrong input */\nfunction f(actual) {}" };
  const config = (severity) => ({
    ...DEFAULT_CONFIG,
    analysis: {
      ...DEFAULT_CONFIG.analysis,
      rules: { "invalid-jsdoc": severity },
    },
  });
  assert.deepEqual(await findingsFor(files, config("off")), []);
  const findings = await findingsFor(files, config("error"));
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "error");
});
