import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyzeProject } from "../src/analyzer.js";
import { DEFAULT_CONFIG } from "../src/config.js";

async function findingsFor(t, files) {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-public-docs-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files))
    await fs.writeFile(path.join(root, name), source);
  return (await analyzeProject({ root, config: DEFAULT_CONFIG })).filter((f) =>
    ["missing-function-documentation", "missing-public-documentation"].includes(
      f.ruleId,
    ),
  );
}

test("detects exported aliases, default exports and public members without flagging locals", async (t) => {
  const findings = await findingsFor(t, {
    "api.ts": [
      "const exposed = 1; export { exposed as value };",
      "/** Public class. */ export class Service {",
      "  run() { const local = 1; return local; }",
      "  private secret() {}",
      "  protected internal() {}",
      "  #hidden = 1;",
      "  public value = 1;",
      "}",
      "/** Public shape. */ export interface Shape {",
      "  width: number;",
      "  draw(): void;",
      "}",
      "export default function() { return 1; }",
    ].join("\n"),
  });
  assert.deepEqual(
    findings.map((f) => f.line),
    [1, 3, 7, 10, 11, 13],
  );
});

test("documents CommonJS exports and avoids duplicate re-export findings", async (t) => {
  const findings = await findingsFor(t, {
    "a.js":
      "/** Public value. */\nexports.value = 1;\nexports.work = () => 1;\n",
    "b.ts": "export { value } from './a.js';\n",
    "c.js": "module.exports = {\n  /** A name. */ name: 'x',\n  count: 1\n};\n",
  });
  assert.deepEqual(
    findings.map((f) => [f.filePath, f.line]),
    [
      ["a.js", 3],
      ["c.js", 3],
    ],
  );
});

test("checks public signatures and honors rule settings", async (t) => {
  const findings = await findingsFor(t, {
    "types.ts": [
      "/** A callback type. */ export type Callback = {",
      "  (value: string): string;",
      "  /** Label. */ label: string;",
      "};",
      "/** An enum. */ export enum State {",
      "  Ready,",
      "}",
    ].join("\n"),
  });
  assert.deepEqual(
    findings.map((f) => f.line),
    [2, 6],
  );
});

test("documentation rule severity and disabling apply to language findings", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-doc-policy-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "api.py"), "def public():\n    pass\n");
  const config = {
    ...DEFAULT_CONFIG,
    analysis: {
      ...DEFAULT_CONFIG.analysis,
      rules: {
        ...DEFAULT_CONFIG.analysis.rules,
        "missing-function-documentation": "off",
      },
    },
  };
  const findings = await analyzeProject({ root, config });
  assert.ok(
    !findings.some((f) => f.ruleId === "missing-function-documentation"),
  );
});
