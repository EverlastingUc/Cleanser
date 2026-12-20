import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG as config } from "../src/config.js";
import { analyzeProject } from "../src/analyzer.js";
import { streamAnalysis } from "../src/analysis-stream.js";

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-stream-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  version: 1\n",
  );
  await fs.writeFile(
    path.join(root, "first.js"),
    'import "./missing.js"; export function run(){return 1;}',
  );
  await fs.writeFile(path.join(root, "later.toml"), "x=1\nx=2\n");
  return { root, config };
}

test("NDJSON obeys slow writes and matches buffered findings in source order", async (t) => {
  const options = await fixture(t);
  const expected = await analyzeProject(options);
  const records = [];
  let outstanding = 0;
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, encoding, next) {
      assert.equal(++outstanding, 1);
      setImmediate(() => {
        records.push(JSON.parse(chunk));
        outstanding--;
        next();
      });
    },
  });
  const summary = await streamAnalysis({ ...options, output });
  assert.deepEqual(records, JSON.parse(JSON.stringify(expected)));
  assert.ok(records.some((r) => r.ruleId === "broken-import"));
  assert.ok(records.some((r) => r.filePath === "later.toml"));
  assert.equal(summary.total, records.length);
  assert.equal(summary.total, summary.info + summary.warning + summary.error);
  assert.equal(output.listenerCount("error"), 0);
});

test("a later input failure preserves earlier output and an interrupted writer aborts analysis", async (t) => {
  const options = await fixture(t);
  const later = path.join(options.root, "later.toml");
  await fs.writeFile(later, Buffer.from([255]));
  const records = [];
  await assert.rejects(
    analyzeProject({ ...options, onFinding: (f) => records.push(f) }),
    /UTF-8/,
  );
  assert.ok(
    records.length > 0 && records.every((r) => r.filePath === "first.js"),
  );
  let count = 0;
  const output = new Writable({
    write(chunk, encoding, next) {
      count++;
      next(Object.assign(new Error("closed pipe"), { code: "EPIPE" }));
    },
  });
  await assert.rejects(streamAnalysis({ ...options, output }), {
    code: "EPIPE",
  });
  assert.equal(count, 1);
});

test("CLI puts a terminal summary or error on stderr and leaves stdout as finding records", async (t) => {
  const { root } = await fixture(t);
  const run = () =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/cli.js", import.meta.url)),
        "analyze",
        "--format=ndjson",
      ],
      { cwd: root, encoding: "utf8" },
    );
  const first = run();
  assert.equal(first.status, 1);
  const rows = first.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(rows.every((r) => r.ruleId));
  const summary = JSON.parse(first.stderr);
  assert.equal(summary.type, "summary");
  assert.equal(summary.total, rows.length);
  await fs.writeFile(path.join(root, "later.toml"), Buffer.from([255]));
  const failed = run();
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stderr).type, "error");
  assert.ok(failed.stdout.includes("first.js"));
});
