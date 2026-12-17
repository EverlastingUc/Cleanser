import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getMissingPluginDependencies, runPlugin } from "cleanser/plugin-api";
import { teamStyle } from "../examples/plugin-api/team-style.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the example plugin detects TypeScript AST patterns without modifying source", async () => {
  const source = [
    'const text = "debugger;"; // debugger;',
    "function run() {",
    "  debugger;",
    '  console.warn("legacy logger");',
    "}",
  ].join("\n");

  const findings = runPlugin(teamStyle, {
    source,
    filePath: "src/example.ts",
  });

  assert.deepEqual(
    findings.map((finding) => ({
      ruleId: finding.ruleId,
      severity: finding.severity,
      line: finding.line,
      column: finding.column,
    })),
    [
      {
        ruleId: "custom/team-style/no-debugger",
        severity: "warning",
        line: 3,
        column: 3,
      },
      {
        ruleId: "custom/team-style/no-console",
        severity: "warning",
        line: 4,
        column: 3,
      },
    ],
  );
  assert.equal(
    source,
    [
      'const text = "debugger;"; // debugger;',
      "function run() {",
      "  debugger;",
      '  console.warn("legacy logger");',
      "}",
    ].join("\n"),
  );

  const packageJson = JSON.parse(
    await fs.readFile(path.join(root, "package.json"), "utf8"),
  );
  assert.deepEqual(getMissingPluginDependencies(teamStyle, packageJson), []);
});

test("the plugin API example runner emits a reusable JSON report", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(root, "examples", "plugin-api", "run.mjs")],
    { cwd: root, encoding: "utf8" },
  );
  const report = JSON.parse(output);

  assert.equal(report.plugin, "team-style");
  assert.deepEqual(report.missingDependencies, []);
  assert.deepEqual(
    report.findings.map((finding) => finding.ruleId),
    ["custom/team-style/no-debugger", "custom/team-style/no-console"],
  );
});
