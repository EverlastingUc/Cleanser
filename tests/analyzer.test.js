import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "../src/config.js";
import {
  analyzeProject,
  getSafeQuickFix,
  getSafeQuickFixes,
  assessSafeQuickFix,
  createSafeFixPlan,
  applySafeFixPlan,
  listRules,
} from "../src/analyzer.js";

const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function withProject(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-analysis-"));
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("rule registry has unique, documented IDs and valid severities", () => {
  const rules = listRules();
  const ids = rules.map((rule) => rule.id);

  assert.equal(new Set(ids).size, ids.length);
  assert.ok(rules.length > 0);
  for (const rule of rules) {
    assert.match(rule.id, /^[a-z][a-z0-9-]+$/);
    assert.ok(rule.description.length > 0);
    assert.ok(["info", "warning", "error"].includes(rule.severity));
  }
});

test("rules command lists built-in IDs without needing project configuration", () => {
  const result = spawnSync(process.execPath, [cliPath, "rules"], {
    encoding: "utf8",
  });

  assert.equal(result.status, 0);
  assert.match(result.stdout, /syntax-error\terror/);
  assert.match(result.stdout, /prefer-const\tinfo/);
});

test("uses compiler symbols to find unused declarations without flagging exports", async () => {
  await withProject(async (root) => {
    const file = path.join(root, "sample.ts");
    const source = [
      "export {};",
      "export const publicValue = 1;",
      "const unusedValue = 2;",
      "let unusedMutableValue = 3;",
      "function unusedFunction(_ignored: string, used: number) { return used; }",
      "class UnusedClass {}",
    ].join("\n");
    await fs.writeFile(file, source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const unused = findings.filter((finding) =>
      finding.ruleId.startsWith("unused-"),
    );

    assert.deepEqual(
      unused.map((finding) => finding.ruleId),
      ["unused-constant", "unused-variable", "unused-function", "unused-class"],
    );
    assert.ok(unused.every((finding) => finding.filePath === "sample.ts"));
    assert.equal(await fs.readFile(file, "utf8"), source);
  });
});

test("detects empty function and empty catch bodies independently", async () => {
  await withProject(async (root) => {
    const source = [
      "export function emptyFunction() {}",
      "export function handlesFailure() {",
      "  try {",
      "    throw new Error('failure');",
      "  } catch (error) {}",
      "}",
    ].join("\n");
    await fs.writeFile(path.join(root, "empty-bodies.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const ruleIds = findings.map((finding) => finding.ruleId);

    assert.equal(
      ruleIds.filter((ruleId) => ruleId === "empty-function").length,
      1,
    );
    assert.equal(
      ruleIds.filter((ruleId) => ruleId === "empty-catch").length,
      1,
    );
    assert.equal(ruleIds.includes("empty-block"), false);
  });
});

test("analyzer ignores configured non-code formatter files", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "sample.ts"),
      "export {};\nlet unused = 1;",
    );
    await fs.writeFile(path.join(root, "notes.md"), "const alsoUnused = 2;");
    await fs.writeFile(path.join(root, "settings.json"), '{"value": 1}');

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.ok(findings.some((finding) => finding.filePath === "sample.ts"));
    assert.ok(findings.every((finding) => finding.filePath.endsWith(".ts")));
  });
});

test("analyzes Node ESM and CommonJS JavaScript and TypeScript extensions", async () => {
  await withProject(async (root) => {
    for (const extension of ["mjs", "cjs", "mts", "cts"]) {
      await fs.writeFile(
        path.join(root, `sample.${extension}`),
        "export {};\nconst unusedValue = 1;",
      );
    }

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const unusedFiles = new Set(
      findings
        .filter((finding) => finding.ruleId === "unused-constant")
        .map((finding) => finding.filePath),
    );
    assert.deepEqual([...unusedFiles].sort(), [
      "sample.cjs",
      "sample.cts",
      "sample.mjs",
      "sample.mts",
    ]);
  });
});

test("configuration can disable rules or override their severity", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "sample.ts"),
      "export {};\nlet unused = 1;",
    );
    const config = {
      ...DEFAULT_CONFIG,
      analysis: {
        rules: {
          "unused-constant": "off",
          "unused-variable": "error",
        },
      },
    };
    const findings = await analyzeProject({ root, config });

    assert.equal(
      findings.some((finding) => finding.ruleId === "unused-constant"),
      false,
    );
    assert.equal(
      findings.find((finding) => finding.ruleId === "unused-variable")
        ?.severity,
      "error",
    );
  });
});

test("reports deterministic security patterns without exposing secret material", async () => {
  await withProject(async (root) => {
    const apiKey = "k_live_A8hK9vZmQ2pL0xT7";
    const password = "correct-horse-battery-42";
    const privateKeyBody = "A".repeat(80);
    const privateKey = `-----BEGIN PRIVATE KEY-----\n${privateKeyBody}\n-----END PRIVATE KEY-----`;
    const urlUsername = "deploy-user";
    const urlPassword = "deploy-password";
    const source = [
      'import { exec as run } from "node:child_process";',
      `const apiKey = ${JSON.stringify(apiKey)};`,
      `const password = ${JSON.stringify(password)};`,
      `const signingKey = ${JSON.stringify(privateKey)};`,
      'const redirect = "javascript:alert(1)";',
      `const credentialUrl = ${JSON.stringify(`https://${urlUsername}:${urlPassword}@example.com/api`)};`,
      'const remote = "http://example.com/api";',
      'eval("run(" + input + ")");',
      'const dynamic = new Function("return 1");',
      'run("git status " + request.args);',
      'createHash("md5");',
      "Math.random();",
      "database.query(`SELECT * FROM users WHERE name = ${userName}`);",
      "element.innerHTML = html;",
      "path.join(__dirname, request.params.fileName);",
      "deserialize(payload);",
      'fs.writeFile("output.txt", data, { mode: 0o777 });',
      'const placeholderKey = "YOUR_API_KEY";',
      'const placeholderPassword = "changeme";',
      'const localService = "http://localhost:3000";',
    ].join("\n");
    await fs.writeFile(path.join(root, "security.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const securityFindings = findings.filter((finding) =>
      finding.ruleId.match(
        /^(?:hardcoded-|private-key|suspicious-url|unsafe-|dangerous-shell|insecure-|weak-crypto|sql-injection|xss-|path-traversal)/,
      ),
    );
    const ruleIds = new Set(securityFindings.map((finding) => finding.ruleId));

    for (const ruleId of [
      "hardcoded-api-key",
      "hardcoded-password",
      "private-key",
      "suspicious-url",
      "insecure-http",
      "unsafe-eval",
      "unsafe-dynamic-code",
      "dangerous-shell-command",
      "weak-cryptography",
      "insecure-random",
      "sql-injection-risk",
      "xss-risk",
      "path-traversal-risk",
      "unsafe-deserialization",
      "insecure-file-permissions",
    ]) {
      assert.ok(ruleIds.has(ruleId), `Expected security finding ${ruleId}.`);
    }

    const serializedFindings = JSON.stringify(securityFindings);
    for (const secret of [
      apiKey,
      password,
      privateKeyBody,
      "BEGIN PRIVATE KEY",
      urlUsername,
      urlPassword,
    ]) {
      assert.equal(
        serializedFindings.includes(secret),
        false,
        `Security diagnostics must not expose sensitive value: ${secret.slice(0, 8)}`,
      );
    }
  });
});

test("detects nested and overlapping regex quantifiers without flagging simple patterns", async () => {
  await withProject(async (root) => {
    const source = [
      "const nested = /(a+)+$/;",
      "const overlapping = /(a|aa)+$/;",
      "const bounded = /^[a-z]{1,12}$/;",
      "const simple = /^[a-z]+$/;",
    ].join("\n");
    await fs.writeFile(path.join(root, "regex-risk.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const regexFindings = findings.filter(
      (finding) => finding.ruleId === "regex-dos-risk",
    );

    assert.equal(regexFindings.length, 2);
    assert.deepEqual(
      regexFindings.map((finding) => finding.line),
      [1, 2],
    );
  });
});

test("detects dynamic HTML passed to DOM insertion methods but ignores static markup", async () => {
  await withProject(async (root) => {
    const source = [
      "const userInput = getInput();",
      'element.insertAdjacentHTML("beforeend", userInput);',
      "document.write(userInput);",
      "document.writeln(userInput);",
      'element.insertAdjacentHTML("beforeend", "<p>static</p>");',
      'document.write("<p>static</p>");',
    ].join("\n");
    await fs.writeFile(path.join(root, "dom-xss.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const xssFindings = findings.filter(
      (finding) => finding.ruleId === "xss-risk",
    );

    assert.equal(xssFindings.length, 3);
    assert.deepEqual(
      xssFindings.map((finding) => finding.line),
      [2, 3, 4],
    );
  });
});

test("analyzes dated TODOs, FIXME markers, duplicate and empty comments, and commented code", async () => {
  await withProject(async (root) => {
    const source = [
      "//",
      "// TODO [due: 2000-01-01] finish the compatibility migration.",
      "// FIXME verify the fallback behavior.",
      "// This shared explanation describes the expected behavior clearly.",
      "// This shared explanation describes the expected behavior clearly.",
      "// const disabledValue = computeValue();",
      "export {};",
    ].join("\n");
    await fs.writeFile(path.join(root, "comments.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const commentFindings = findings.filter((finding) =>
      [
        "outdated-todo",
        "fixme-comment",
        "duplicate-comment",
        "empty-comment",
        "commented-out-code",
      ].includes(finding.ruleId),
    );

    assert.deepEqual(
      commentFindings.map((finding) => finding.ruleId),
      [
        "empty-comment",
        "outdated-todo",
        "fixme-comment",
        "duplicate-comment",
        "commented-out-code",
      ],
    );
    assert.ok(commentFindings.every((finding) => finding.line > 0));
  });
});

test("checks public JSDoc descriptions, parameters, return tags, and parameter names", async () => {
  await withProject(async (root) => {
    const source = [
      "/** Public helper for a value. */",
      "export function describe(value: string): string { return value; }",
      "/**",
      " * Public helper with invalid tags.",
      " * @param value the input value",
      " * @param value duplicate parameter tag",
      " * @param missing unknown parameter",
      " */",
      "export function formatValue(value: string): string { return value; }",
      "export class PublicClass {}",
      "/** Complete helper.",
      " * @param value the input value",
      " * @returns the formatted value",
      " */",
      "export function complete(value: string): string { return value; }",
    ].join("\n");
    await fs.writeFile(path.join(root, "api.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const docs = findings.filter(
      (finding) =>
        finding.ruleId.includes("documentation") ||
        finding.ruleId === "invalid-jsdoc",
    );
    const ruleIds = docs.map((finding) => finding.ruleId);

    assert.ok(ruleIds.includes("missing-function-documentation"));
    assert.ok(ruleIds.includes("missing-parameter-documentation"));
    assert.ok(ruleIds.includes("missing-return-documentation"));
    assert.equal(
      ruleIds.filter((ruleId) => ruleId === "invalid-jsdoc").length,
      2,
    );
    assert.equal(
      docs.some((finding) => finding.filePath === "api.ts" && finding.line > 0),
      true,
    );
    assert.equal(
      docs.some((finding) => finding.message.includes("complete")),
      false,
    );
  });
});

test("checks JSDoc coverage for exported interfaces, types, enums, and variables", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-jsdoc-"));
  try {
    await fs.writeFile(
      path.join(root, "public.ts"),
      [
        "export interface Options { enabled: boolean }",
        "export type Result = string;",
        "export enum State { Ready }",
        "export const defaultOptions = {};",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.equal(
      findings.filter(
        (finding) => finding.ruleId === "missing-public-documentation",
      ).length,
      6, // Four declarations, one interface property and one enum member.
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("measures conservative function, class, dependency, and duplication thresholds", async () => {
  await withProject(async (root) => {
    const branches = Array.from(
      { length: 16 },
      (_, index) => `  if (value === ${index}) return ${index};`,
    );
    const longBody = Array.from(
      { length: 52 },
      (_, index) => `  const item${index} = ${index};`,
    );
    const imports = Array.from(
      { length: 21 },
      (_, index) => `import "package-${index}";`,
    );
    const classBody = [
      "class LargeClass {",
      ...Array.from({ length: 102 }, (_, index) => `  // line ${index}`),
      "}",
    ];
    const source = [
      ...imports,
      "export {};",
      "function branchy(value, a, b, c, d, e) {",
      ...branches,
      "}",
      "function deeplyNested(value) {",
      "  if (value) {",
      "    if (value) {",
      "      if (value) {",
      "        if (value) {",
      "          if (value) return value;",
      "        }",
      "      }",
      "    }",
      "  }",
      "}",
      "function longFunction() {",
      ...longBody,
      "}",
      "function duplicateOne() { const a = 1; const b = 2; const c = 3; return a + b + c; }",
      "function duplicateTwo() { const a = 1; const b = 2; const c = 3; return a + b + c; }",
      ...classBody,
    ].join("\n");
    await fs.writeFile(path.join(root, "metrics.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const ruleIds = new Set(findings.map((finding) => finding.ruleId));
    for (const ruleId of [
      "high-cyclomatic-complexity",
      "high-cognitive-complexity",
      "long-function",
      "deep-nesting",
      "too-many-parameters",
      "large-class",
      "too-many-dependencies",
      "duplicate-code",
    ]) {
      assert.ok(ruleIds.has(ruleId), `Expected metric finding ${ruleId}.`);
    }
  });
});

test("verifies all five partial code-quality rules with isolated runtime fixtures", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "duplicate-a.ts"),
      [
        "export function first(value: number) {",
        "  const one = value + 1;",
        "  const two = one + 1;",
        "  const three = two + 1;",
        "  return three;",
        "}",
      ].join("\n"),
    );
    await fs.writeFile(
      path.join(root, "duplicate-b.ts"),
      [
        "export function second(value: number) {",
        "  const one = value + 1;",
        "  const two = one + 1;",
        "  const three = two + 1;",
        "  return three;",
        "}",
      ].join("\n"),
    );
    await fs.writeFile(
      path.join(root, "dead.ts"),
      "export function dead(unusedParameter: number) { return 1; const unreachable = 2; }",
    );
    await fs.writeFile(
      path.join(root, "empty-block.ts"),
      "export function emptyBlock(flag: boolean) { if (flag) {} }",
    );
    await fs.writeFile(
      path.join(root, "unused-label.ts"),
      "export function labels() { unusedLabel: { 1; } }",
    );
    await fs.writeFile(
      path.join(root, "redundant.ts"),
      "export function redundant() { 1 + 2; return; }",
    );
    await fs.writeFile(
      path.join(root, "conditions.ts"),
      [
        "export function conditions(flag: boolean) {",
        "  if (true) return 1;",
        "  if (flag) return 2; else if (flag) return 3;",
        "  return 4;",
        "}",
      ].join("\n"),
    );
    await fs.writeFile(
      path.join(root, "types.ts"),
      "export let count: number = 1;",
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const byRule = (ruleId) =>
      findings.filter((finding) => finding.ruleId === ruleId);

    for (const ruleId of [
      "duplicate-code",
      "unreachable-code",
      "redundant-expression",
      "redundant-return",
      "constant-condition",
      "repeated-branch-condition",
      "redundant-type-annotation",
      "unused-parameter",
      "empty-block",
      "unused-label",
    ]) {
      assert.ok(
        byRule(ruleId).length > 0,
        `Expected runtime evidence for ${ruleId}.`,
      );
    }

    assert.ok(
      byRule("duplicate-code").some(
        (finding) =>
          finding.filePath === "duplicate-b.ts" &&
          finding.message ===
            "Function body duplicates code in duplicate-a.ts.",
      ),
      "Cross-file duplicates should identify the source using a relative path.",
    );
    assert.ok(
      byRule("unreachable-code").some(
        (finding) => finding.filePath === "dead.ts",
      ),
    );
    assert.ok(
      byRule("unused-parameter").some(
        (finding) => finding.filePath === "dead.ts",
      ),
      "Parameters of exported functions should still be checked for unused bindings.",
    );
    assert.ok(
      byRule("redundant-type-annotation").some(
        (finding) => finding.filePath === "types.ts",
      ),
    );
  });
});

test("reports duplicate imports, declarations, and unreachable statements", async () => {
  await withProject(async (root) => {
    const source = [
      'import { first } from "./module.js";',
      'import { second } from "./module.js";',
      "const duplicate = 1;",
      "const duplicate = 2;",
      "function unreachable() { return 1; const afterReturn = 2; }",
    ].join("\n");
    await fs.writeFile(path.join(root, "sample.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const ruleIds = findings.map((finding) => finding.ruleId);

    assert.ok(ruleIds.includes("duplicate-import"));
    assert.ok(ruleIds.includes("unused-import"));
    assert.ok(ruleIds.includes("duplicate-declaration"));
    assert.ok(ruleIds.includes("unreachable-code"));
    assert.ok(
      findings.every((finding) => finding.line > 0 && finding.column > 0),
    );
  });
});

test("reports conservative import order, grouping, and path style candidates", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "src", "imports.ts"),
      [
        'import type { Zed } from "z-package";',
        'import type { Alpha } from "a-package";',
        'import { readFile } from "node:fs";',
        'import { useThing } from "package";',
        'import { localThing } from "./local/../mod.js";',
        'import { anotherThing } from "./other";',
      ].join("\n"),
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const rules = new Set(findings.map((finding) => finding.ruleId));
    for (const ruleId of [
      "import-order",
      "import-grouping",
      "import-path-normalization",
      "relative-import-consistency",
    ]) {
      assert.ok(rules.has(ruleId), `Expected import finding ${ruleId}.`);
    }
    assert.ok(
      findings
        .filter((finding) => finding.ruleId.startsWith("import-"))
        .every((finding) => finding.severity === "info"),
    );
  });
});

test("reports identity array maps as copy-allocation candidates", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "src", "arrays.ts"),
      [
        "export {};",
        "const values = [1, 2].map((value) => value);",
        "const changed = [1, 2].map((value) => value + 1);",
      ].join("\n"),
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const candidates = findings.filter(
      (finding) => finding.ruleId === "redundant-array-operation",
    );
    assert.equal(candidates.length, 1);
    assert.match(candidates[0].message, /map still creates a shallow copy/);
    assert.equal(candidates[0].severity, "info");
  });
});

test("reports explicit AST findings and conservative refactoring suggestions", async () => {
  await withProject(async (root) => {
    const source = [
      "function empty() {}",
      "function run(flag: boolean) {",
      "  if (1 < 2) {}",
      "  if (flag) { return; } else { console.log(flag); }",
      "  let stable = 1;",
      "  const result = flag ? true : false;",
      "  console.log(stable, result);",
      "  return;",
      "}",
      "try {} catch {}",
      "0;",
    ].join("\n");
    await fs.writeFile(path.join(root, "sample.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const ruleIds = findings.map((finding) => finding.ruleId);

    for (const ruleId of [
      "empty-function",
      "empty-catch",
      "constant-condition",
      "unnecessary-else",
      "prefer-const",
      "redundant-ternary",
      "redundant-return",
      "redundant-expression",
    ]) {
      assert.ok(ruleIds.includes(ruleId), `Expected ${ruleId} to be reported.`);
    }
  });
});

test("suggests primitive template literals and guarded nullish operators", async () => {
  await withProject(async (root) => {
    const source = [
      "export function greeting(name: string) { return 'Hello, ' + name; }",
      "export function optionalName(user: { name: string } | null | undefined) {",
      "  return user != null ? user.name : undefined;",
      "}",
      "export function fallback(value: string | null | undefined, other: string) {",
      "  return value == null ? other : value;",
      "}",
      "export function strictNull(value: string | null | undefined) {",
      "  return value === null ? 'missing' : value;",
      "}",
      "export function objectString(value: { toString(): string }) {",
      "  return 'value=' + value;",
      "}",
    ].join("\n");
    await fs.writeFile(path.join(root, "suggestions.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const byRule = (ruleId) =>
      findings.filter((finding) => finding.ruleId === ruleId);

    assert.equal(byRule("prefer-template-literal").length, 1);
    assert.equal(byRule("prefer-optional-chain").length, 1);
    assert.equal(byRule("prefer-nullish-coalescing").length, 1);
    assert.equal(
      await fs.readFile(path.join(root, "suggestions.ts"), "utf8"),
      source,
    );
  });
});

test("suggests object shorthand only for identical safe property names", async () => {
  await withProject(async (root) => {
    const source = [
      "const value = 1;",
      "export const object = { value: value, renamed: value, ['computed']: value };",
      "const proto = { __proto__: __proto__ };",
    ].join("\n");
    await fs.writeFile(path.join(root, "object.js"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const suggestions = findings.filter(
      (finding) => finding.ruleId === "object-shorthand",
    );
    assert.equal(suggestions.length, 1);
    assert.match(suggestions[0].message, /object shorthand/);
    assert.equal(
      await fs.readFile(path.join(root, "object.js"), "utf8"),
      source,
    );
  });
});

test("reports empty literal spreads without rewriting source", async () => {
  await withProject(async (root) => {
    const source =
      "export const values = [...[], 1];\nexport const object = { ...{}, ok: true };\n";
    const file = path.join(root, "spreads.js");
    await fs.writeFile(file, source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.equal(
      findings.filter((finding) => finding.ruleId === "empty-spread").length,
      2,
    );
    assert.equal(await fs.readFile(file, "utf8"), source);
  });
});

test("suggests var replacements and reports safe repeated conditions and return await", async () => {
  await withProject(async (root) => {
    const source = [
      "export {};",
      "function branches(first: boolean, second: boolean) {",
      "  if (first) {} else if (second) {} else if (first) {}",
      "}",
      "function sideEffectCondition() {",
      "  if (isReady()) {} else if (isReady()) {}",
      "}",
      "function variables() {",
      "  var immutable = 1;",
      "  var mutable = 1;",
      "  mutable++;",
      "  var redeclared = 1;",
      "  var redeclared = 2;",
      "  let stable = 1;",
      "  return immutable + mutable + redeclared + stable;",
      "}",
      "async function redundantAwait(value: Promise<number>) { return await value; }",
      "async function caughtAwait(value: Promise<number>) {",
      "  try { return await value; } catch { return 0; }",
      "}",
      "async function finalAwait(value: Promise<number>) {",
      "  try { return await value; } finally { console.log('finished'); }",
      "}",
      "function assertions(value: string) {",
      "  const sameType = value as string;",
      "  const nonNull = value!;",
      "  const changedType = value as unknown;",
      "  return sameType + nonNull + String(changedType);",
      "}",
    ].join("\n");
    await fs.writeFile(path.join(root, "suggestions.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const byRule = (ruleId) =>
      findings.filter((finding) => finding.ruleId === ruleId);

    assert.equal(byRule("repeated-branch-condition").length, 1);
    assert.equal(byRule("prefer-let").length, 1);
    assert.equal(byRule("prefer-const").length, 2);
    assert.equal(byRule("unnecessary-return-await").length, 1);
    assert.equal(byRule("unnecessary-type-assertion").length, 2);
    assert.ok(
      byRule("repeated-branch-condition")[0].line === 3,
      "The duplicate finding should point to the repeated condition.",
    );
  });
});

test("reports only primitive annotations redundant for mutable literal bindings", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "annotations.ts"),
      [
        "export let count: number = 1;",
        'export let label: string = "Cleanser";',
        "export let enabled: boolean = true;",
        'export const fixed: string = "literal type is intentionally widened";',
        'export let computed: number = Number("1");',
        "export let union: 1 | 2 = 1;",
      ].join("\n"),
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const redundant = findings.filter(
      (finding) => finding.ruleId === "redundant-type-annotation",
    );
    assert.deepEqual(
      redundant.map((finding) => finding.line),
      [1, 2, 3],
    );
    assert.ok(redundant.every((finding) => finding.severity === "info"));
  });
});

test("reports redundant parentheses around atomic and safely ungrouped expressions", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "parentheses.ts"),
      [
        "export function render(value: string) {",
        "  const first = (value);",
        "  const second = (3);",
        "  const third = (true);",
        '  const grouped = (value + "!");',
        '  ("use strict");',
        "  return `${first}${second}${third}${grouped}`;",
        "}",
      ].join("\n"),
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const redundant = findings.filter(
      (finding) => finding.ruleId === "redundant-parentheses",
    );
    assert.deepEqual(
      redundant.map((finding) => finding.line),
      [2, 3, 4, 5],
    );
    assert.ok(redundant.every((finding) => finding.severity === "info"));
  });
});

test("applies analysis rule overrides by project-relative file pattern", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(
      path.join(root, "index.ts"),
      "export {}; const unused = 1;",
    );
    await fs.writeFile(
      path.join(root, "src", "nested.ts"),
      "export {}; const unused = 1;",
    );
    const config = {
      ...DEFAULT_CONFIG,
      overrides: [
        {
          files: ["src/**/*.ts"],
          rules: { "unused-constant": "off" },
        },
      ],
    };

    const findings = await analyzeProject({ root, config });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "unused-constant")
        .map((finding) => finding.filePath),
      ["index.ts"],
    );
  });
});

test("reports only outer compile-time constant expressions without rewriting", async () => {
  await withProject(async (root) => {
    const file = path.join(root, "constants.ts");
    const source = [
      "export {};",
      "const numeric = 2 * (3 + 4);",
      'const text = "clean" + "ser";',
      "const shortCircuit = false && unknownCall();",
      "const selected = true ? 7 : unknownCall();",
      "const dynamic = input + 1;",
    ].join("\n");
    await fs.writeFile(file, source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const constants = findings.filter(
      (finding) => finding.ruleId === "constant-expression",
    );
    assert.equal(constants.length, 4);
    assert.deepEqual(
      constants.map((finding) => finding.message),
      [
        "This expression always evaluates to 14.",
        'This expression always evaluates to "cleanser".',
        "This expression always evaluates to false.",
        "This expression always evaluates to 7.",
      ],
    );
    assert.equal(await fs.readFile(file, "utf8"), source);
  });
});

test("reports parse errors as findings instead of changing malformed files", async () => {
  await withProject(async (root) => {
    const file = path.join(root, "broken.js");
    const source = "const = ;";
    await fs.writeFile(file, source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });

    assert.ok(findings.some((finding) => finding.ruleId === "syntax-error"));
    assert.equal(await fs.readFile(file, "utf8"), source);
  });
});

test("detects standalone pure array and object literals as redundant statements", async () => {
  await withProject(async (root) => {
    const source = [
      "[1, 2, , 4];",
      "({ answer: 42, enabled: true });",
      "[...values];",
      "({ [key]: 1 });",
    ].join("\n");
    await fs.writeFile(path.join(root, "redundant.ts"), source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.equal(
      findings.filter((finding) => finding.ruleId === "redundant-expression")
        .length,
      2,
    );
  });
});

test("does not call top-level script globals unused without module evidence", async () => {
  await withProject(async (root) => {
    await fs.writeFile(path.join(root, "script.js"), "const globalValue = 1;");

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });

    assert.equal(
      findings.some((finding) => finding.ruleId === "unused-constant"),
      false,
    );
  });
});

test("tracks JavaScript imports and preserves exported module bindings", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "api.js"),
      "export function usedApi() {} export function publicApi() {}",
    );
    await fs.writeFile(
      path.join(root, "consumer.js"),
      'import { usedApi, publicApi as unusedApi } from "./api.js"; usedApi();',
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });

    assert.equal(
      findings.filter((finding) => finding.ruleId === "unused-import").length,
      1,
      JSON.stringify(findings),
    );
    assert.equal(
      findings.some(
        (finding) =>
          finding.filePath === "api.js" && finding.ruleId === "unused-function",
      ),
      false,
    );
  });
});

test("analyze emits machine-readable output and never edits source files", async () => {
  await withProject(async (root) => {
    const init = spawnSync(process.execPath, [cliPath, "init"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(init.status, 0);

    const file = path.join(root, "sample.js");
    const source = "module.exports = {}; const unused = 1;";
    await fs.writeFile(file, source);

    const result = spawnSync(
      process.execPath,
      [cliPath, "analyze", "--format=json"],
      {
        cwd: root,
        encoding: "utf8",
      },
    );

    assert.equal(result.status, 1);
    const findings = JSON.parse(result.stdout);
    assert.ok(findings.some((finding) => finding.ruleId === "unused-constant"));
    assert.equal(await fs.readFile(file, "utf8"), source);
    await assert.rejects(fs.access(path.join(root, ".cleanser-backups")));
  });
});

test("safe quick fixes cover only comment-free, low-risk source suggestions", () => {
  const source = "const value = { item: item };\nconst copy = (value);\n";
  const shorthand = getSafeQuickFix(
    source,
    "sample.ts",
    "object-shorthand",
    source.indexOf("item: item"),
    source.indexOf("item: item") + "item: item".length,
  );
  assert.deepEqual(shorthand, {
    start: source.indexOf("item: item"),
    end: source.indexOf("item: item") + "item: item".length,
    newText: "item",
    title: "Use object property shorthand",
  });

  const commented = "const value = { item /* keep */ : item };";
  assert.equal(
    getSafeQuickFix(
      commented,
      "sample.ts",
      "object-shorthand",
      commented.indexOf("item"),
      commented.indexOf("item /*") + "item /* keep */ : item".length,
    ),
    undefined,
  );

  const parenthesized = "const value = (item);";
  const parenthesesStart = parenthesized.indexOf("(item)");
  assert.equal(
    getSafeQuickFix(
      parenthesized,
      "sample.ts",
      "redundant-parentheses",
      parenthesesStart,
      parenthesesStart + "(item)".length,
    )?.newText,
    "item",
  );

  const booleanConditional = "const flag = (value ? true : false);";
  const conditionalStart = booleanConditional.indexOf("value ?");
  assert.deepEqual(
    getSafeQuickFix(
      booleanConditional,
      "sample.ts",
      "redundant-ternary",
      conditionalStart,
      booleanConditional.indexOf("false") + "false".length,
    ),
    {
      start: conditionalStart,
      end: booleanConditional.indexOf("false") + "false".length,
      newText: "!!(value)",
      title: "Simplify boolean conditional",
    },
  );

  const typeImports =
    'import type { Zebra } from "zebra";\nimport type { Alpha } from "alpha";\nexport {};';
  const importStart = typeImports.indexOf('"alpha"');
  assert.deepEqual(
    getSafeQuickFix(
      typeImports,
      "sample.ts",
      "import-order",
      importStart,
      importStart + '"alpha"'.length,
    ),
    {
      start: 0,
      end: typeImports.indexOf("\nexport"),
      newText:
        'import type { Alpha } from "alpha";\nimport type { Zebra } from "zebra";',
      title: "Sort type-only imports",
    },
  );

  const groupedImports =
    'import local from "./local.js";\nimport packageValue from "package";';
  const groupedQuickFix = getSafeQuickFix(
    groupedImports,
    "sample.ts",
    "import-grouping",
    groupedImports.indexOf('"package"'),
    groupedImports.indexOf('"package"') + '"package"'.length,
  );
  assert.equal(groupedQuickFix?.title, "Separate import groups");
  assert.equal(groupedQuickFix?.newText, "\n\n");

  const duplicateNamedImports =
    'import { first } from "shared";\nimport { second as renamed } from "shared";';
  const duplicateImportStart = duplicateNamedImports.lastIndexOf('"shared"');
  assert.deepEqual(
    getSafeQuickFix(
      duplicateNamedImports,
      "sample.ts",
      "duplicate-import",
      duplicateImportStart,
      duplicateImportStart + '"shared"'.length,
    ),
    {
      start: 0,
      end: duplicateNamedImports.length,
      newText: 'import { first, second as renamed } from "shared";',
      title: "Merge duplicate named imports",
    },
  );

  const duplicateWithCollision =
    'import { value } from "shared";\nimport { value as value } from "shared";';
  const collisionStart = duplicateWithCollision.lastIndexOf('"shared"');
  assert.equal(
    getSafeQuickFix(
      duplicateWithCollision,
      "sample.ts",
      "duplicate-import",
      collisionStart,
      collisionStart + '"shared"'.length,
    ),
    undefined,
  );

  const duplicateWithComment =
    'import { first } from "shared";\n// keep this comment\nimport { second } from "shared";';
  const commentStart = duplicateWithComment.lastIndexOf('"shared"');
  assert.equal(
    getSafeQuickFix(
      duplicateWithComment,
      "sample.ts",
      "duplicate-import",
      commentStart,
      commentStart + '"shared"'.length,
    ),
    undefined,
  );

  const literalConcatenation = 'const label = "item: " + 3 + true;';
  const concatenationStart = literalConcatenation.indexOf('"item: "');
  assert.deepEqual(
    getSafeQuickFix(
      literalConcatenation,
      "sample.ts",
      "prefer-template-literal",
      concatenationStart,
      literalConcatenation.length - 1,
    ),
    {
      start: concatenationStart,
      end: literalConcatenation.length - 1,
      newText: "`item: ${3}${true}`",
      title: "Convert concatenation to a template literal",
    },
  );
  const arithmeticGrouping = 'const total = "total: " + (1 + 2);';
  const arithmeticStart = arithmeticGrouping.indexOf('"total: "');
  assert.equal(
    getSafeQuickFix(
      arithmeticGrouping,
      "sample.ts",
      "prefer-template-literal",
      arithmeticStart,
      arithmeticGrouping.length - 1,
    )?.newText,
    "`total: ${(1 + 2)}`",
  );
  assert.equal(
    getSafeQuickFix(
      '"value: " + value',
      "sample.ts",
      "prefer-template-literal",
      0,
      '"value: " + value'.length,
    ),
    undefined,
  );

  const nullishFallback =
    "const result = value == null ? buildFallback() : value;";
  const nullishStart = nullishFallback.indexOf("value == null");
  assert.deepEqual(
    getSafeQuickFix(
      nullishFallback,
      "sample.ts",
      "prefer-nullish-coalescing",
      nullishStart,
      nullishFallback.length - 1,
    ),
    {
      start: nullishStart,
      end: nullishFallback.length - 1,
      newText: "value ?? buildFallback()",
      title: "Use nullish coalescing",
    },
  );

  const optionalAccess = "const result = user != null ? user.profile : void 0;";
  const optionalStart = optionalAccess.indexOf("user != null");
  assert.deepEqual(
    getSafeQuickFix(
      optionalAccess,
      "sample.ts",
      "prefer-optional-chain",
      optionalStart,
      optionalAccess.length - 1,
    ),
    {
      start: optionalStart,
      end: optionalAccess.length - 1,
      newText: "user?.profile",
      title: "Use optional chaining",
    },
  );

  const optionalElement = "const result = user == null ? void 0 : user[key];";
  const optionalElementStart = optionalElement.indexOf("user == null");
  assert.equal(
    getSafeQuickFix(
      optionalElement,
      "sample.ts",
      "prefer-optional-chain",
      optionalElementStart,
      optionalElement.length - 1,
    )?.newText,
    "user?.[key]",
  );

  const strictNullish = "const result = value === null ? fallback : value;";
  const strictStart = strictNullish.indexOf("value === null");
  assert.equal(
    getSafeQuickFix(
      strictNullish,
      "sample.ts",
      "prefer-nullish-coalescing",
      strictStart,
      strictNullish.length - 1,
    ),
    undefined,
  );

  const commentedNullish =
    "const result = value == null ? /* preserve */ fallback : value;";
  const commentedStart = commentedNullish.indexOf("value == null");
  assert.equal(
    getSafeQuickFix(
      commentedNullish,
      "sample.ts",
      "prefer-nullish-coalescing",
      commentedStart,
      commentedNullish.length - 1,
    ),
    undefined,
  );

  const repeatedBranch =
    "const ready = true; if (ready) start(); else if (ready) stop(); else retry();";
  const repeatedConditionStart = repeatedBranch.lastIndexOf("ready");
  assert.deepEqual(
    getSafeQuickFix(
      repeatedBranch,
      "sample.ts",
      "repeated-branch-condition",
      repeatedConditionStart,
      repeatedConditionStart + "ready".length,
    ),
    {
      start: repeatedBranch.indexOf(" else"),
      end: repeatedBranch.length,
      newText: " else retry();",
      title: "Remove repeated else-if branch",
    },
  );
  const commentedBranch =
    "if (ready) start(); /* keep */ else if (ready) stop();";
  const commentedConditionStart = commentedBranch.lastIndexOf("ready");
  assert.equal(
    getSafeQuickFix(
      commentedBranch,
      "sample.ts",
      "repeated-branch-condition",
      commentedConditionStart,
      commentedConditionStart + "ready".length,
    ),
    undefined,
  );
});

test("safe quick-fix batches deduplicate fixes and reject overlaps", () => {
  const source = "const value = { item: item };\nconst copy = (value);";
  const findings = [
    {
      ruleId: "object-shorthand",
      start: source.indexOf("item: item"),
      end: source.indexOf("item: item") + "item: item".length,
    },
    {
      ruleId: "object-shorthand",
      start: source.indexOf("item: item"),
      end: source.indexOf("item: item") + "item: item".length,
    },
    {
      ruleId: "redundant-parentheses",
      start: source.indexOf("(value)"),
      end: source.indexOf("(value)") + "(value)".length,
    },
    {
      ruleId: "redundant-parentheses",
      start: source.indexOf("value);"),
      end: source.indexOf("value);") + "value".length,
    },
  ];
  const fixes = getSafeQuickFixes(source, "sample.ts", findings);
  assert.equal(fixes.length, 2);
  assert.deepEqual(
    fixes.map(({ title }) => title),
    ["Use object property shorthand", "Remove redundant parentheses"],
  );
});

test("safe-fix assessment explains fixability", () => {
  const source = "const value = { item: item };";
  const start = source.indexOf("item: item");
  const automatic = assessSafeQuickFix(
    source,
    "sample.ts",
    "object-shorthand",
    start,
    start + "item: item".length,
  );
  const manual = assessSafeQuickFix(
    source,
    "sample.ts",
    "unsupported-rule",
    start,
    start + "item: item".length,
  );

  assert.equal(automatic.fixable, true);
  assert.equal(automatic.confidence, "HIGH");
  assert.match(automatic.reason, /rule-specific transformation/);
  assert.equal(manual.fixable, false);
  assert.equal(manual.confidence, "LOW");
  assert.match(manual.reason, /manual review/);
});

test("safe-fix plans report every conflicting edit instead of choosing one", () => {
  const source = "const value = ({ item: item });";
  const propertyStart = source.indexOf("item: item");
  const parenthesesStart = source.indexOf("({");
  const parenthesesEnd = source.indexOf(");") + 1;
  const plan = createSafeFixPlan(source, "sample.ts", [
    {
      ruleId: "object-shorthand",
      start: propertyStart,
      end: propertyStart + "item: item".length,
    },
    {
      ruleId: "redundant-parentheses",
      start: parenthesesStart,
      end: parenthesesEnd,
    },
  ]);

  assert.equal(plan.fixes.length, 0);
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].reason, "overlapping-edits");
  assert.ok(plan.assessments.every((assessment) => !assessment.fixable));
  assert.ok(
    plan.assessments.every((assessment) => assessment.confidence === "LOW"),
  );
  assert.ok(
    plan.assessments.every((assessment) =>
      /overlaps another/.test(assessment.reason),
    ),
  );
  assert.deepEqual(
    new Set([plan.conflicts[0].first.ruleId, plan.conflicts[0].second.ruleId]),
    new Set(["object-shorthand", "redundant-parentheses"]),
  );
  assert.equal(applySafeFixPlan(source, plan), source);
});

test("safe-fix plans apply disjoint edits and reject stale source snapshots", () => {
  const source = "const value = { item: item };\nconst copy = (value);";
  const propertyStart = source.indexOf("item: item");
  const parenthesesStart = source.indexOf("(value)");
  const plan = createSafeFixPlan(source, "sample.ts", [
    {
      ruleId: "object-shorthand",
      start: propertyStart,
      end: propertyStart + "item: item".length,
    },
    {
      ruleId: "redundant-parentheses",
      start: parenthesesStart,
      end: parenthesesStart + "(value)".length,
    },
  ]);

  assert.equal(plan.conflicts.length, 0);
  assert.equal(plan.fixes.length, 2);
  assert.equal(
    applySafeFixPlan(source, plan),
    "const value = { item };\nconst copy = value;",
  );
  assert.throws(
    () => applySafeFixPlan(source.replace("item: item", "other: other"), plan),
    /Safe-fix plan is stale/,
  );
});

test("safe-fix application rejects modified plan contents", () => {
  const source = "const value = (item);";
  const start = source.indexOf("(item)");
  const plan = createSafeFixPlan(source, "sample.ts", [
    {
      ruleId: "redundant-parentheses",
      start,
      end: start + "(item)".length,
    },
  ]);
  const overlapping = {
    ...plan,
    fixes: [
      ...plan.fixes,
      {
        ...plan.fixes[0],
        start: plan.fixes[0].start + 1,
        end: plan.fixes[0].end,
        title: "Tampered overlapping edit",
      },
    ],
  };
  assert.throws(
    () => applySafeFixPlan(source, overlapping),
    /plan integrity check failed/,
  );

  const outOfRange = {
    ...plan,
    fixes: [{ ...plan.fixes[0], end: source.length + 1 }],
  };
  assert.throws(
    () => applySafeFixPlan(source, outOfRange),
    /plan integrity check failed/,
  );
});

test("redundant expression fixes preserve script completion, comments and statement boundaries", () => {
  const fixFor = (source, expression, ruleId = "redundant-expression") => {
    const start = source.indexOf(expression);
    return getSafeQuickFix(
      source,
      "sample.js",
      ruleId,
      start,
      start + expression.length,
    );
  };
  const script = "[1, 2];\nrun();";
  assert.equal(fixFor(script, "[1, 2]"), undefined);
  const source = "function run() { [1, 2]; }";
  assert.deepEqual(fixFor(source, "[1, 2]"), {
    start: source.indexOf("[1, 2]"),
    end: source.indexOf(";") + 1,
    newText: "",
    title: "Remove redundant expression statement",
  });
  for (const expression of [
    "[1 /* keep */]",
    "+[1]",
    "+({})",
    "+1n",
    "[...items]",
    "({ [key()]: 1 })",
    "obj.value",
    "missing",
    "void call()",
    "(call(), 1)",
    "1n + 1",
  ]) {
    assert.equal(
      fixFor(`function run() { ${expression}; }`, expression),
      undefined,
      expression,
    );
  }
  for (const expression of [
    "1n",
    "-1n",
    "~1n",
    "void [1]",
    "typeof ({})",
    "(![])",
    "(1, 2)",
    "true ? [1] : call()",
  ]) {
    assert.ok(
      fixFor(`function run() { ${expression}; }`, expression),
      expression,
    );
  }
  assert.equal(
    fixFor(
      "function run() { /* keep */ return; }",
      "return;",
      "redundant-return",
    ),
    undefined,
  );
  assert.equal(
    fixFor(
      "function run() { if (true) return; call(); }",
      "return;",
      "redundant-return",
    ),
    undefined,
  );
  assert.equal(
    fixFor("function run() { return 1; }", "return 1;", "redundant-return"),
    undefined,
  );
});

test("redundant statement findings and guarded plans preserve execution and policy", async () => {
  await withProject(async (root) => {
    const source = [
      "function run(flag) {",
      "  0;",
      '  "use strict";',
      "  if (flag) [1]; else this.count++;",
      "  const fn = () => { this.count++; }",
      "  (void 0);",
      "  this.count++;",
      "  void [1];",
      "  (1, 2);",
      "  return;",
      "}",
      "function rejected() { +[1]; +1n; missing; void call(); }",
      "globalThis.count = 0;",
      "run(true); run(false);",
      "console.log(globalThis.count);",
    ].join("\n");
    const file = path.join(root, "sample.js");
    await fs.writeFile(file, source);
    const ruleIds = ["redundant-expression", "redundant-return"];
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((finding) => ruleIds.includes(finding.ruleId));
    assert.deepEqual(
      findings.map((finding) => source.slice(finding.start, finding.end)),
      ["0", "[1]", "(void 0)", "void [1]", "(1, 2)", "return;"],
    );
    const denied = createSafeFixPlan(source, file, findings, {
      rule_approvals: {
        "redundant-expression": "DECLINE",
        "redundant-return": "DECLINE",
      },
    });
    assert.equal(denied.fixes.length, 0);
    const plan = createSafeFixPlan(source, file, findings);
    assert.equal(plan.fixes.length, findings.length);
    const rewritten = applySafeFixPlan(source, plan);
    assert.throws(() => applySafeFixPlan(source + "\n", plan), /stale/);
    const run = (text) =>
      spawnSync(process.execPath, ["-e", text], { encoding: "utf8" });
    const original = run(source);
    const changed = run(rewritten);
    assert.equal(original.status, 0, original.stderr);
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(original.stdout, "3\n");
    assert.equal(changed.stdout, original.stdout);
    assert.match(rewritten, /if \(flag\) ; else/);
    assert.match(rewritten, /;\s*"use strict"/);
    await fs.writeFile(file, rewritten);
    const remaining = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((finding) => ruleIds.includes(finding.ruleId));
    assert.equal(remaining.length, 0);
  });
});

test("detects alpha-renamed duplicates within a file without erasing literals or property names", async () => {
  await withProject(async (root) => {
    const source = [
      "export function original(input: number) {",
      "  const first = input + 1;",
      "  const second = first * 2;",
      "  const third = second - 3;",
      "  return third;",
      "}",
      "export function renamed(source: number) {",
      "  const seed = source + 1;",
      "  const doubled = seed * 2;",
      "  const output = doubled - 3;",
      "  return output;",
      "}",
      "export function differentLiteral(source: number) {",
      "  const seed = source + 2;",
      "  const doubled = seed * 2;",
      "  const output = doubled - 3;",
      "  return output;",
      "}",
      "export function differentProperty(source: { value: number }) {",
      "  const seed = source.amount + 1;",
      "  const doubled = seed * 2;",
      "  const output = doubled - 3;",
      "  return output;",
      "}",
      "export function shorthandOriginal(input: number) {",
      "  const first = input + 1;",
      "  const second = first * 2;",
      "  const third = second - 3;",
      "  return { third };",
      "}",
      "export function shorthandRenamed(source: number) {",
      "  const seed = source + 1;",
      "  const doubled = seed * 2;",
      "  const output = doubled - 3;",
      "  return { output };",
      "}",
      "export function destructureOriginal(source: { value: number }) {",
      "  const { value } = source;",
      "  const first = value + 1;",
      "  const second = first * 2;",
      "  const third = second - 3;",
      "  return third;",
      "}",
      "export function destructureRenamed(source: { amount: number }) {",
      "  const { amount } = source;",
      "  const seed = amount + 1;",
      "  const doubled = seed * 2;",
      "  const output = doubled - 3;",
      "  return output;",
      "}",
    ].join("\n");
    await fs.writeFile(path.join(root, "duplicates.ts"), source);

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const duplicates = findings.filter(
      (finding) => finding.ruleId === "duplicate-code",
    );

    assert.equal(duplicates.length, 1);
    assert.deepEqual(
      duplicates.map((finding) => ({
        line: finding.line,
        message: finding.message,
      })),
      [
        {
          line: 7,
          message: "Function body duplicates code in duplicates.ts.",
        },
      ],
    );
  });
});

test("matches alpha-renamed duplicate bodies across files only when imported symbols match", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "shared.ts"),
      "export function normalize(value: string) { return value; }",
    );
    await fs.writeFile(
      path.join(root, "other.ts"),
      "export function normalize(value: string) { return value; }",
    );
    await fs.writeFile(
      path.join(root, "a.ts"),
      [
        'import { normalize as formatValue } from "./shared.js";',
        "export function first(input: string) {",
        "  const trimmed = input.trim();",
        "  const lowered = trimmed.toLowerCase();",
        "  const normalized = formatValue(lowered);",
        "  return normalized;",
        "}",
      ].join("\n"),
    );
    await fs.mkdir(path.join(root, "nested"));
    await fs.writeFile(
      path.join(root, "nested", "b.ts"),
      [
        'import { normalize as transformValue } from "../shared.js";',
        "export function second(source: string) {",
        "  const trimmedValue = source.trim();",
        "  const lowerValue = trimmedValue.toLowerCase();",
        "  const resultValue = transformValue(lowerValue);",
        "  return resultValue;",
        "}",
      ].join("\n"),
    );
    await fs.writeFile(
      path.join(root, "c.ts"),
      [
        'import { normalize as formatValue } from "./other.js";',
        "export function third(input: string) {",
        "  const trimmed = input.trim();",
        "  const lowered = trimmed.toLowerCase();",
        "  const normalized = formatValue(lowered);",
        "  return normalized;",
        "}",
      ].join("\n"),
    );

    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const duplicates = findings.filter(
      (finding) => finding.ruleId === "duplicate-code",
    );

    assert.deepEqual(
      duplicates.map((finding) => ({
        filePath: finding.filePath,
        message: finding.message,
      })),
      [
        {
          filePath: "nested/b.ts",
          message: "Function body duplicates code in a.ts.",
        },
      ],
    );
  });
});

test("near duplicate detection is opt-in, deterministic and keeps exact duplicates separate", async () => {
  await withProject(async (root) => {
    const body = (value) =>
      [
        "  const first = input + 1;",
        "  const second = first * 2;",
        "  const third = second + 3;",
        "  const fourth = third * 4;",
        `  return fourth + ${value};`,
      ].join("\n");
    await fs.writeFile(
      path.join(root, "a.ts"),
      `export function alpha(input: number) {\n${body(5)}\n}\n`,
    );
    await fs.writeFile(
      path.join(root, "b.ts"),
      `export function beta(input: number) {\n${body(6)}\n}\n`,
    );
    const base = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.ok(
      !base.some((finding) => finding.ruleId === "near-duplicate-code"),
    );
    const config = {
      ...DEFAULT_CONFIG,
      analysis: {
        ...DEFAULT_CONFIG.analysis,
        rules: { "near-duplicate-code": "info" },
      },
    };
    const findings = await analyzeProject({ root, config });
    assert.deepEqual(findings, await analyzeProject({ root, config }));
    const near = findings.filter(
      (finding) => finding.ruleId === "near-duplicate-code",
    );
    assert.equal(near.length, 1);
    assert.equal(near[0].filePath, "b.ts");
    assert.match(near[0].message, /80%/);
    assert.ok(!findings.some((finding) => finding.ruleId === "duplicate-code"));
    await fs.writeFile(
      path.join(root, "b.ts"),
      `export function beta(input: number) {\n${body(5)}\n}\n`,
    );
    const exact = await analyzeProject({ root, config });
    assert.ok(exact.some((finding) => finding.ruleId === "duplicate-code"));
    assert.ok(
      !exact.some((finding) => finding.ruleId === "near-duplicate-code"),
    );
  });
});

test("near duplicate rule respects per-file overrides and ignores unrelated functions", async () => {
  await withProject(async (root) => {
    const source = (n) =>
      `export function f(x: number) { const a=x+1; const b=a*2; const c=b+3; const d=c*4; return d+${n}; }`;
    await fs.writeFile(path.join(root, "a.ts"), source(5));
    await fs.writeFile(path.join(root, "b.ts"), source(6));
    await fs.writeFile(
      path.join(root, "c.ts"),
      "export function other(x: number) { const a = String(x); const b = a.trim(); const c = b.length; const d = c > 0; return d; }",
    );
    const config = {
      ...DEFAULT_CONFIG,
      overrides: [
        { files: ["b.ts"], rules: { "near-duplicate-code": "warning" } },
      ],
    };
    const findings = await analyzeProject({ root, config });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "near-duplicate-code")
        .map((finding) => [finding.filePath, finding.severity]),
      [["b.ts", "warning"]],
    );
  });
});

test("does not report identical text that captures different lexical bindings as duplicate code", async () => {
  await withProject(async (root) => {
    const source = [
      "export function one() { const value = 1; return function a() { const x = value; const y = x + 1; const z = y * 2; return z; }; }",
      "export function two() { const value = 2; return function b() { const x = value; const y = x + 1; const z = y * 2; return z; }; }",
    ].join("\n");
    await fs.writeFile(path.join(root, "scopes.ts"), source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.ok(!findings.some((finding) => finding.ruleId === "duplicate-code"));
  });
});

test("comment analysis ignores literal text and still finds actual comments", async () => {
  await withProject(async (root) => {
    const source = [
      "const text = `hello ${name} // FIXME in template`; // FIXME actual",
      "const pattern = /[//] FIXME/; /* FIXME actual block */",
      "const jsx = <div>// FIXME in JSX text</div>; // FIXME actual JSX",
      "const nested = `a ${1 /* FIXME inside expression */} b`;",
    ].join("\n");
    await fs.writeFile(path.join(root, "comments.tsx"), source);
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((finding) => finding.ruleId === "fixme-comment");
    assert.deepEqual(
      findings.map((finding) => finding.line),
      [1, 2, 3, 4],
    );
    assert.ok(
      findings.every(
        (finding) =>
          !source.slice(finding.start, finding.end).includes("in template"),
      ),
    );
  });
});

test("reports constant ternary conditions without treating dynamic conditions as constant", async () => {
  await withProject(async (root) => {
    const source = [
      "export const a = (2 > 1) ? 'yes' : 'no';",
      "export const b = false ? 1 : 2;",
      "export const c = input ? 1 : 2;",
    ].join("\n");
    await fs.writeFile(path.join(root, "ternary.ts"), source);
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((finding) => finding.ruleId === "constant-condition");
    assert.deepEqual(
      findings.map((finding) => finding.line),
      [1, 2],
    );
    assert.match(findings[0].message, /true/);
    assert.match(findings[1].message, /false/);
  });
});

test("quick fixes respect approval and preserve the source on stale plans", () => {
  const source = "const item = 1; const value = { item: item };";
  const start = source.indexOf("item: item");
  const finding = { ruleId: "object-shorthand", start, end: start + 10 };
  const denied = createSafeFixPlan(source, "sample.ts", [finding], {
    rule_approvals: {},
  });
  assert.equal(denied.fixes.length, 0);
  assert.equal(applySafeFixPlan(source, denied), source);
  const allowed = createSafeFixPlan(source, "sample.ts", [finding], {
    rule_approvals: { "object-shorthand": "APPROVE" },
  });
  assert.equal(
    applySafeFixPlan(source, allowed),
    "const item = 1; const value = { item };",
  );
  assert.throws(
    () => applySafeFixPlan(source + "\n", allowed),
    /changed|stale|mismatch/i,
  );
});

test("aggressive mode permits only approved unused type-only import removal", () => {
  const source =
    'import type { Foo } from "./types";\nexport const value = 1;\n';
  const start = source.indexOf("Foo");
  const finding = { ruleId: "unused-import", start, end: start + 3 };
  const plan = (mode, text = source, approvals = undefined) =>
    createSafeFixPlan(text, "sample.ts", [finding], {
      mode,
      rule_approvals: approvals,
    });
  assert.equal(plan("safe").fixes.length, 0);
  assert.equal(
    applySafeFixPlan(source, plan("aggressive")),
    "\nexport const value = 1;\n",
  );
  assert.equal(
    plan("aggressive", source, { "unused-import": "DECLINE" }).fixes.length,
    0,
  );
  const script = 'import type { Foo } from "./types";';
  assert.equal(plan("aggressive", script).fixes.length, 0);
  const valueImport = source.replace("type ", "     ");
  assert.equal(plan("aggressive", valueImport).fixes.length, 0);
});

test("aggressive import fix uses a real unused-import finding", async () => {
  await withProject(async (root) => {
    const source =
      'import type { Foo } from "./types";\nexport const value = 1;\n';
    await fs.writeFile(path.join(root, "sample.ts"), source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const plan = createSafeFixPlan(source, "sample.ts", findings, {
      mode: "aggressive",
    });
    assert.equal(plan.fixes.length, 1);
    assert.equal(applySafeFixPlan(source, plan), "\nexport const value = 1;\n");
  });
});

test("nullish fixes preserve fallback and surrounding expression precedence", () => {
  const source = "const result = (value == null ? a || b : value) * 2;";
  const start = source.indexOf("value ==");
  const end = source.indexOf(") *");
  const fix = getSafeQuickFix(
    source,
    "sample.ts",
    "prefer-nullish-coalescing",
    start,
    end,
  );
  assert.equal(fix.newText, "value ?? (a || b)");
  const ungrouped = "const result = 2 * (value == null ? a ? b : c : value);";
  const from = ungrouped.indexOf("value ==");
  const to = ungrouped.indexOf(");");
  const nested = getSafeQuickFix(
    ungrouped,
    "sample.ts",
    "prefer-nullish-coalescing",
    from,
    to,
  );
  assert.equal(nested.newText, "value ?? (a ? b : c)");
});

test("template conversion preserves numeric addition before string concatenation", () => {
  const source = 'const result = 1 + 2 + " items";';
  const start = source.indexOf("1 +");
  const fix = getSafeQuickFix(
    source,
    "sample.ts",
    "prefer-template-literal",
    start,
    source.length - 1,
  );
  assert.equal(fix?.newText, "${1 + 2} items".replace(/^/, "`") + "`");
  const invalid = 'const result = 1n + 2 + " items";';
  assert.equal(
    getSafeQuickFix(
      invalid,
      "sample.ts",
      "prefer-template-literal",
      invalid.indexOf("1n"),
      invalid.length - 1,
    ),
    undefined,
  );
});

test("strict paired nullish guards require the same stable local binding", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "sample.ts"),
      [
        "export function read(x: {name: string} | null | undefined) {",
        "  return x === null || x === void 0 ? undefined : x.name;",
        "}",
        "export function other(x: {name: string} | null, y: undefined) {",
        "  return x === null || x === y ? undefined : x.name;",
        "}",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.equal(
      findings.filter((f) => f.ruleId === "prefer-optional-chain").length,
      1,
    );
  });
});

test("inline type specifiers are not reordered as erased import declarations", () => {
  const source = 'import { type Z } from "z";\nimport { type A } from "a";\n';
  const start = source.indexOf('"a"');
  assert.equal(
    getSafeQuickFix(source, "sample.ts", "import-order", start, start + 3),
    undefined,
  );
});

test("strict paired guards can produce a guarded optional-chain edit", () => {
  const source =
    "function f(x) { return x === null || x === void 0 ? void 0 : x.name; }";
  const start = source.indexOf("x ===");
  const fix = getSafeQuickFix(
    source,
    "sample.ts",
    "prefer-optional-chain",
    start,
    source.indexOf(";"),
  );
  assert.equal(fix?.newText, "(x?.name)");
  const different = source.replace("x === void 0", "y === void 0");
  assert.equal(
    getSafeQuickFix(
      different,
      "sample.ts",
      "prefer-optional-chain",
      start,
      different.indexOf(";"),
    ),
    undefined,
  );
});

test("duplicate import merging preserves aliases and refuses attributes", () => {
  const source =
    'import { a as first } from "pkg";\nimport { b as second } from "pkg";';
  const start = source.lastIndexOf('"pkg"');
  const fix = getSafeQuickFix(
    source,
    "sample.ts",
    "duplicate-import",
    start,
    start + 5,
  );
  assert.ok(fix);
  assert.match(fix.newText, /a as first/);
  assert.match(fix.newText, /b as second/);
  const attributed =
    'import { a } from "pkg";\nimport { b } from "pkg" with { type: "json" };';
  const at = attributed.lastIndexOf('"pkg"');
  assert.equal(
    getSafeQuickFix(attributed, "sample.ts", "duplicate-import", at, at + 5),
    undefined,
  );
});

test("typed template fixes accept primitives and reject uncertain coercion", () => {
  const cases = [
    [
      'function f(name: string) { return "Hello " + name; }',
      '"Hello " + name',
      "`Hello ${name}`",
    ],
    [
      'function f(n: number) { return "Count: " + (n + 2); }',
      '"Count: " + (n + 2)',
      "`Count: ${(n + 2)}`",
    ],
    ['function f(n: bigint) { return "N: " + n; }', '"N: " + n', "`N: ${n}`"],
  ];
  for (const [source, expression, expected] of cases) {
    const start = source.indexOf(expression);
    assert.equal(
      getSafeQuickFix(
        source,
        "sample.ts",
        "prefer-template-literal",
        start,
        start + expression.length,
      )?.newText,
      expected,
    );
  }
  for (const type of ["unknown", "any", "symbol", "{ toString(): string }"]) {
    const source = `function f(value: ${type}) { return "Value: " + value; }`;
    const expression = '"Value: " + value';
    const start = source.indexOf(expression);
    assert.equal(
      getSafeQuickFix(
        source,
        "sample.ts",
        "prefer-template-literal",
        start,
        start + expression.length,
      ),
      undefined,
    );
  }
});

test("optional chaining accepts global undefined but rejects shadowed fallbacks", () => {
  const source = "const result = user == null ? undefined : user.name;";
  const start = source.indexOf("user ==");
  assert.equal(
    getSafeQuickFix(
      source,
      "sample.ts",
      "prefer-optional-chain",
      start,
      source.length - 1,
    )?.newText,
    "user?.name",
  );
  const shadowed =
    "function f(undefined: number) { return user == null ? undefined : user.name; }";
  const from = shadowed.indexOf("user ==");
  const to = shadowed.indexOf(";", from);
  assert.equal(
    getSafeQuickFix(shadowed, "sample.ts", "prefer-optional-chain", from, to),
    undefined,
  );
});

test("duplicate comparison stays bounded on deeply nested bodies, ignores generated files and suppresses overlapping reports", async () => {
  await withProject(async (root) => {
    const nested = "(".repeat(40) + "value" + ")".repeat(40);
    const source = (
      name,
      operation = "log",
    ) => `export function ${name}(value) {
    function helper(x){ const a=x+1; const b=a*2; const c=b+3; return c; }
    const first=helper(value);
    console.${operation}(first);
    return ${nested};
  }`;
    for (const [file, name] of [
      ["a.js", "alpha"],
      ["b.js", "beta"],
      ["more.generated.js", "ignored"],
    ])
      await fs.writeFile(path.join(root, file), source(name));
    const duplicates = async (min = 4) =>
      (
        await analyzeProject({
          root,
          config: {
            ...DEFAULT_CONFIG,
            analysis: {
              ...DEFAULT_CONFIG.analysis,
              duplicate_min_statements: min,
            },
          },
        })
      ).filter((f) => f.ruleId === "duplicate-code");
    assert.deepEqual(
      (await duplicates()).map((f) => [f.filePath, f.line]),
      [["b.js", 1]],
    );
    assert.deepEqual(await duplicates(5), []);
    await fs.writeFile(path.join(root, "b.js"), source("beta", "warn"));
    assert.deepEqual(
      (await duplicates()).map((f) => f.line),
      [2],
    );
  });
});

test("duplicate analysis retains locations and deterministic reporting across many project files", async () => {
  await withProject(async (root) => {
    for (let n = 0; n < 100; n++)
      await fs.writeFile(
        path.join(root, `module-${n}.ts`),
        `export function fn${n}(x:number){const a=x+1;const b=a*2;const c=b-4;return c;}`,
      );
    const duplicates = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "duplicate-code");
    assert.equal(duplicates.length, 99);
    assert.ok(
      duplicates.every(
        (f) =>
          f.line === 1 && f.column === 17 && f.message.includes("module-0.ts"),
      ),
    );
  });
});

test("parentheses fixes preserve token boundaries and reject grouped expressions and comments", () => {
  for (const [source, fragment, replacement] of [
    ["function f(){return(value)}", "(value)", " value"],
    ["const s = (1).toString();", "(1)", "1 "],
    ["const x = (a + b) * c;", "(a + b)", undefined],
    ["const x = (/* keep */ a);", "(/* keep */ a)", undefined],
    ['("use strict");', '("use strict")', undefined],
  ]) {
    const start = source.indexOf(fragment);
    assert.equal(
      getSafeQuickFix(
        source,
        "sample.ts",
        "redundant-parentheses",
        start,
        start + fragment.length,
      )?.newText,
      replacement,
    );
  }
});

test("grouped parentheses preserve precedence and optional chain boundaries", () => {
  for (const [source, fragment, allowed] of [
    ["const x = (a + b);", "(a + b)", true],
    ["const x = (a + b) * c;", "(a + b)", false],
    ["const x = ((a + b));", "((a + b))", true],
    ["const x = (obj?.a).b;", "(obj?.a)", false],
    ['("use strict");', '("use strict")', false],
    ["const x = (a /* keep */ + b);", "(a /* keep */ + b)", false],
  ]) {
    const start = source.indexOf(fragment);
    const fix = getSafeQuickFix(
      source,
      "sample.ts",
      "redundant-parentheses",
      start,
      start + fragment.length,
    );
    assert.equal(Boolean(fix), allowed, source);
  }
});

test("commented code requires valid code syntax and ignores prose", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "comments.ts"),
      [
        "// return to the previous page",
        "// const is a keyword in JavaScript",
        "// return value;",
        "// const value = compute();",
        "// import { thing } from './thing.js';",
        "/*",
        " * if (ready) {",
        " *   run();",
        " * }",
        " */",
        "// const broken = ;",
        "// @param value the input",
        "export {};",
      ].join("\n"),
    );
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "commented-out-code");
    assert.deepEqual(
      findings.map((f) => f.line),
      [3, 4, 5, 6],
    );
  });
});

test("boolean simplification preserves runtime coercion, short circuiting and effects", async () => {
  await withProject(async (root) => {
    const source = [
      "let calls = 0;",
      "function hit() { calls++; return 2; }",
      "function run() {",
      "  const a = (hit() > 1) === true;",
      "  const b = false || (hit() < 1);",
      "  const c = !!(hit() === 2);",
      "  const d = hit() ? false : false;",
      "  const e = hit() ? true : false;",
      "  const f = 2 === true;",
      "  const g = !!hit();",
      "  const h = (hit() > 0) && false;",
      "  return!true;",
      "}",
      "console.log(run(), calls);",
    ].join("\n");
    const file = path.join(root, "boolean.js");
    await fs.writeFile(file, source);
    const rules = ["redundant-ternary", "redundant-boolean-expression"];
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => rules.includes(f.ruleId));
    assert.equal(findings.length, 6);
    const plan = createSafeFixPlan(source, file, findings);
    assert.equal(plan.fixes.length, 6);
    const changed = applySafeFixPlan(source, plan);
    for (const input of [source, changed]) {
      const run = spawnSync(process.execPath, ["-e", input], {
        encoding: "utf8",
      });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "false 7\n");
    }
    assert.equal(
      getSafeQuickFix(
        "!/* keep */true",
        file,
        "redundant-boolean-expression",
        0,
        14,
      ),
      undefined,
    );
    assert.equal(
      createSafeFixPlan(source, file, findings, { rule_approvals: {} }).fixes
        .length,
      0,
    );
    assert.throws(() => applySafeFixPlan(source + "\n", plan), /stale/);
  });
});

test("object shorthand handles quoted and literal computed keys, but not proto or dynamic keys", async () => {
  await withProject(async (root) => {
    const source = [
      "const name = 5, __proto__ = null;",
      'const obj = { "name": name, ["name"]: name, name: (name), __proto__: __proto__, ["__proto__"]: __proto__, [String("name")]: name };',
      "console.log(JSON.stringify(obj), Object.getPrototypeOf(obj));",
    ].join("\n");
    const file = path.join(root, "object.js");
    await fs.writeFile(file, source);
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "object-shorthand");
    assert.equal(findings.length, 3);
    const plan = createSafeFixPlan(source, file, findings);
    assert.equal(plan.fixes.length, 3);
    const changed = applySafeFixPlan(source, plan);
    const run = (value) =>
      spawnSync(process.execPath, ["-e", value], { encoding: "utf8" });
    assert.equal(run(changed).status, 0);
    assert.equal(run(source).stdout, run(changed).stdout);
    await fs.writeFile(file, changed);
    assert.equal(
      (await analyzeProject({ root, config: DEFAULT_CONFIG })).filter(
        (f) => f.ruleId === "object-shorthand",
      ).length,
      0,
    );
    const commented = 'const o = { ["name" /* keep */]: name };';
    assert.equal(
      getSafeQuickFix(
        commented,
        file,
        "object-shorthand",
        commented.indexOf("["),
        commented.indexOf(" }"),
      ),
      undefined,
    );
  });
});

test("empty object spreads merge safe removal ranges and leave iterator spreads review-only", async () => {
  await withProject(async (root) => {
    const source = [
      'const obj = { ...{}, ...null, a: 1, ...[], ...false, b: 2, ...void 0, ..."" , };',
      "const nested = { ...{ ...{} } };",
      "const keep = { ...{/* keep */}, x: 1 };",
      "const arr = [...[]];",
      "console.log(JSON.stringify(obj), JSON.stringify(nested), JSON.stringify(keep), JSON.stringify(arr));",
    ].join("\n");
    const file = path.join(root, "spreads.js");
    await fs.writeFile(file, source);
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "empty-spread");
    assert.equal(findings.length, 9);
    const plan = createSafeFixPlan(source, file, findings);
    assert.equal(plan.conflicts.length, 0);
    assert.equal(plan.fixes.length, 4);
    const changed = applySafeFixPlan(source, plan);
    const run = (text) =>
      spawnSync(process.execPath, ["-e", text], { encoding: "utf8" });
    assert.equal(run(changed).status, 0);
    assert.equal(run(changed).stdout, run(source).stdout);
    assert.match(changed, /\/\* keep \*\//);
    assert.match(changed, /\[\.\.\.\[\]\]/);
    await fs.writeFile(file, changed);
    const remaining = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "empty-spread");
    assert.equal(remaining.length, 2);
    assert.equal(createSafeFixPlan(changed, file, remaining).fixes.length, 0);
    const iterator = [
      "const original = Array.prototype[Symbol.iterator];",
      "let first;",
      "try {",
      "  Array.prototype[Symbol.iterator] = function* () { yield 7; };",
      "  first = [...[]][0];",
      "} finally {",
      "  Array.prototype[Symbol.iterator] = original;",
      "}",
      "console.log(first);",
    ].join("\n");
    const iteratorRun = run(iterator);
    assert.equal(iteratorRun.status, 0, iteratorRun.stderr);
    assert.equal(iteratorRun.stdout, "7\n");
    const unsafe = "const a = [...[]];";
    assert.equal(
      getSafeQuickFix(
        unsafe,
        file,
        "empty-spread",
        unsafe.indexOf("..."),
        unsafe.indexOf("];"),
      ),
      undefined,
    );
  });
});

test("import grouping handles same-line, CRLF and CR boundaries without reordering", async () => {
  await withProject(async (root) => {
    for (const newline of ["\n", "\r\n", "\r"]) {
      const source = [
        'import "node:fs";import "package";',
        'import "#alias";',
        'import "./local.js";',
        'import "./another.js";',
      ].join(newline);
      const file = path.join(root, "imports.ts");
      await fs.writeFile(file, source);
      const findings = (
        await analyzeProject({ root, config: DEFAULT_CONFIG })
      ).filter((f) => f.ruleId === "import-grouping");
      assert.equal(findings.length, 3);
      const plan = createSafeFixPlan(source, file, findings);
      assert.equal(plan.fixes.length, 3);
      const changed = applySafeFixPlan(source, plan);
      assert.equal(
        changed,
        [
          'import "node:fs";',
          'import "package";',
          'import "#alias";',
          'import "./local.js";' + newline + 'import "./another.js";',
        ].join(newline + newline),
      );
      await fs.writeFile(file, changed);
      assert.equal(
        (await analyzeProject({ root, config: DEFAULT_CONFIG })).filter(
          (f) => f.ruleId === "import-grouping",
        ).length,
        0,
      );
    }
    const split =
      'import "node:fs";\n\nimport "package";\n\nimport "node:path";';
    const splitFile = path.join(root, "imports.ts");
    await fs.writeFile(splitFile, split);
    const splitFindings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "import-grouping");
    assert.equal(splitFindings.length, 1);
    assert.match(splitFindings[0].message, /split/);
    assert.equal(
      createSafeFixPlan(split, splitFile, splitFindings).fixes.length,
      0,
    );
    const commented = 'import "node:fs"; // keep\nimport "package";';
    const start = commented.indexOf('"package"');
    assert.equal(
      getSafeQuickFix(
        commented,
        "imports.ts",
        "import-grouping",
        start,
        start + 9,
      ),
      undefined,
    );
  });
});

test("relative code import consistency includes reexports, dynamic imports, require and type imports", async () => {
  await withProject(async (root) => {
    const fixtures = {
      "reexport.ts":
        'export { value } from "./a.js"; export { other } from "./b";',
      "dynamic.ts": 'import("./a.js"); import("./b");',
      "require.cjs": 'require("./a.js"); require("./b");',
      "types.ts": 'type A = import("./a.js").A; type B = import("./b").B;',
      "equals.ts": 'import A = require("./a.js"); import B = require("./b");',
      "assets.ts": 'import "./a.css"; import "./b";',
      "shadow.js":
        'function run(require) { require("./a.js"); require("./b"); }',
      "consistent.ts": 'import "./a.js"; export * from "./b.ts";',
      "dynamic-expression.ts": 'import("./a.js"); import(name);',
    };
    for (const [file, source] of Object.entries(fixtures))
      await fs.writeFile(path.join(root, file), source);
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "relative-import-consistency");
    assert.deepEqual(findings.map((f) => f.filePath).sort(), [
      "dynamic.ts",
      "equals.ts",
      "reexport.ts",
      "require.cjs",
      "types.ts",
    ]);
    for (const finding of findings)
      assert.equal(
        createSafeFixPlan(fixtures[finding.filePath], finding.filePath, [
          finding,
        ]).fixes.length,
        0,
      );
  });
});

test("checks inferred primitive annotations on bounded expressions without suggesting edits", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "expressions.ts"),
      [
        "function sample(n: number, name: string, flag: boolean, unknownValue: unknown) {",
        "  let a: number = (1 + 2) * -3;",
        '  let b: string = "Hello " + name;',
        "  let c: string = `Hello ${name}`;",
        "  let d: boolean = !flag;",
        "  let e: bigint = -2n;",
        "  let f: number = n;",
        '  let g: number = Number("1");',
        "  let h: number = +2n;",
        "  let i: string = `value ${unknownValue}`;",
        "  const j: number = 1;",
        "  let k: 1 | 2 = 1;",
        "  let l: number = 1n + 2;",
        "  let m: string = String(name);",
        "}",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const redundant = findings.filter(
      (finding) => finding.ruleId === "redundant-type-annotation",
    );
    assert.deepEqual(
      redundant.map((finding) => finding.line),
      [2, 3, 4, 5, 6, 7],
    );
    for (const finding of redundant) {
      assert.equal(getSafeQuickFix(finding, ""), undefined);
    }
  });
});

test("keeps const annotations that widen literals and reports equal primitive types", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "constants.ts"),
      [
        "function sample(n: number, name: string) {",
        "  const a: number = 1;",
        '  const b: string = "hello";',
        "  const c: number = n * 2;",
        "  const d: string = `Hello ${name}`;",
        "  const e: number = n;",
        "  const f: boolean = true;",
        "}",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [4, 5, 6],
    );
  });
});

test("compares structural annotations with independently inferred bindings", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "structural.ts"),
      [
        "type Point = { x: number; y: number };",
        "interface Named { name: string }",
        "let point: Point = { x: 1, y: 2 };",
        'const named: Named = { name: "Ada" };',
        "let nested: { point: Point } = { point: { x: 1, y: 2 } };",
        "let readonlyValue: { readonly x: number } = { x: 1 };",
        "let optionalValue: { x: number; y?: number } = { x: 1 };",
        "let literalValue: { x: 1 } = { x: 1 };",
        "let callback: { run: () => number } = { run: () => 1 };",
        "let unsafe: Point = { x: 1, y: 2, extra: true };",
        "let commented: /* keep */ Point = { x: 1, y: 2 };",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [3, 4, 5],
    );
  });
});

test("structural annotation probes respect scope and preserve uncertain contracts", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "scope.ts"),
      [
        "function sample() {",
        "  type Local = { value: number };",
        "  const ok: Local = { value: 1 };",
        "  const recursive: { next?: unknown } = {};",
        "  const widened: { value: number | string } = { value: 1 };",
        "  const empty: object = {};",
        "  return ok;",
        "}",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [3],
    );
  });
});

test("compares array element types and preserves readonly and widened contracts", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "arrays.ts"),
      [
        "type Numbers = number[];",
        "let a: Numbers = [1, 2];",
        "const b: number[] = [3, 4];",
        "let c: readonly number[] = [1];",
        "let d: (number | string)[] = [1];",
        "let e: number[] = [];",
        "let f: number[] = [...a];",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [2, 3],
    );
  });
});

test("checks simple function returns and default parameter annotations", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "functions.ts"),
      [
        "type Point = { x: number };",
        "function point(): Point { return { x: 1 }; }",
        "function count(): number { return 1; }",
        "function literal(): number { return 1 as const; }",
        'function greet(name: string = "Ada") { return name; }',
        "function narrow(value: number | string = 1) { return value; }",
        "function required(value: number) { return value; }",
        "function complex(): number { const x = 1; return x; }",
        "async function asynchronous(): Promise<number> { return 1; }",
        "function callback(): () => number { return () => 1; }",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [2, 3, 5, 8],
    );
  });
});

test("checks literal and tuple annotations without losing readonly or literal types", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "tuples.ts"),
      [
        'const label: "ok" = "ok";',
        "const tuple: readonly [1, 2] = [1, 2] as const;",
        "const widened: readonly number[] = [1, 2] as const;",
        "let narrowed: { value: 1 } = { value: 1 };",
        "function choose(flag: boolean): number { if (flag) return 1; return 2; }",
        'function mixed(flag: boolean): number | string { return flag ? 1 : "x"; }',
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [1, 2],
    );
  });
});

test("checks initialized class properties without removing readonly or widened types", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "properties.ts"),
      [
        "type Point = { x: number };",
        "class Example {",
        "  point: Point = { x: 1 };",
        "  count: number = 1;",
        '  readonly label: string = "hello";',
        "  optional?: number;",
        "}",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "redundant-type-annotation")
        .map((finding) => finding.line),
      [3, 4],
    );
  });
});

test("reports when structural annotation inference reaches its per-file limit", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "limit.ts"),
      [
        "type Point = { x: number };",
        ...Array.from(
          { length: 10 },
          (_, i) => `let p${i}: Point = { x: ${i} };`,
        ),
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.equal(
      findings.filter(
        (finding) => finding.ruleId === "redundant-type-annotation",
      ).length,
      8,
    );
    assert.equal(
      findings.filter((finding) => finding.ruleId === "analysis-limit").length,
      1,
    );
  });
});

test("reports stable local boolean contradictions and tautologies only in conditions", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "conditions.ts"),
      [
        "function check(x: boolean, y: boolean) {",
        "  if (x && !x) return 1;",
        "  if (!x || x) return 2;",
        "  if (x && !y) return 3;",
        "  if (read() && !read()) return 4;",
        "  const value = x && !x;",
        "  return value;",
        "}",
      ].join("\n"),
    );
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(
      findings
        .filter((finding) => finding.ruleId === "constant-condition")
        .map((finding) => finding.line),
      [2, 3],
    );
  });
});
