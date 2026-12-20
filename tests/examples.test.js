import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanProject } from "../src/cleaner.js";
import { loadConfig } from "../src/config.js";

const examplesRoot = fileURLToPath(new URL("../examples/", import.meta.url));

test("JavaScript and TypeScript examples are formatter-clean", async () => {
  for (const name of ["javascript", "typescript"]) {
    const root = path.join(examplesRoot, name);
    const results = await cleanProject({
      root,
      config: await loadConfig(root),
      write: false,
    });
    assert.ok(results.length > 0, `Expected source files in ${name} example.`);
    assert.ok(
      results.every((result) => result.status === "unchanged"),
      `Expected every ${name} example source file to already be formatted.`,
    );
  }
});

import { spawnSync } from "node:child_process";
import { analyzeProject } from "../src/analyzer.js";

test("example projects have valid configurations and run without writes", async () => {
  for (const name of [
    "javascript",
    "typescript",
    "toml",
    "xml",
    "formatters",
  ]) {
    const root = path.join(examplesRoot, name);
    const config = await loadConfig(root);
    const results = await cleanProject({ root, config, write: false });
    assert.ok(results.length > 0, name);
    assert.ok(
      results.every((result) => result.status === "unchanged"),
      name,
    );
    if (name === "toml" || name === "xml") {
      assert.deepEqual(await analyzeProject({ root, config }), []);
    }
  }
});

test("local example commands run without credentials or publishing", () => {
  for (const script of [
    "plugin-api/run.mjs",
    "language-adapter/run.mjs",
    "local-ci/run.mjs",
  ]) {
    const result = spawnSync(
      process.execPath,
      [path.join(examplesRoot, script)],
      {
        encoding: "utf8",
        timeout: 60000,
      },
    );
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.ok(result.stdout.length > 0);
  }
});
