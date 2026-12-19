import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import ts from "typescript";
import { parseSyntax } from "../src/ast-cache.js";
import { reportProjectMetrics } from "../src/metrics.js";
import { DEFAULT_CONFIG as config } from "../src/config.js";
import { analyzeProject } from "../src/analyzer.js";
test("syntax trees reuse identical text and invalidate by kind, source, size and LRU", () => {
  const read = (name = "a", text = "let x=1", kind = ts.ScriptKind.JS) =>
    parseSyntax(name, text, kind);
  const first = read();
  assert.equal(read(), first);
  assert.notEqual(read("a", undefined, ts.ScriptKind.TS), first);
  assert.notEqual(read("a", "let x=2"), first);
  const large = " ".repeat(262145);
  assert.notEqual(read("a", large), read("a", large));
  const old = read();
  for (let i = 0; i < 65; i++) read("other" + i);
  assert.notEqual(read(), old);
});
test("parallel metrics match sequential output including parse errors, duplicates and excludes", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-pool-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries({
    "a.ts": "export function f(){let a=1;a++; a++;return a}",
    "b.ts": "export function g(){let a=1;a++; a++;return a}",
    "error.js": "let = ;",
  }))
    await fs.writeFile(path.join(root, name), source);
  const sequential = await reportProjectMetrics({ root, config, workers: 0 });
  assert.equal(sequential.summary.parseErrorCount, 1);
  assert.deepEqual(
    await reportProjectMetrics({ root, config, workers: 2 }),
    sequential,
  );
  await assert.rejects(
    reportProjectMetrics({ root, config, workers: 5 }),
    /workers/,
  );
  const sourceOverrides = new Map([
    [path.join(root, "a.ts"), 'import "./missing";'],
  ]);
  assert.ok(
    (await analyzeProject({ root, config, sourceOverrides })).some(
      (f) => f.ruleId === "broken-import" && f.filePath === "a.ts",
    ),
  );
});
