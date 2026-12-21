import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateProject } from "../bench/lib/generator.js";
import { measure } from "../bench/lib/harness.js";

test("benchmark fixtures are deterministic and imports resolve", async () => {
  const first = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-bench-test-"),
  );
  const second = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-bench-test-"),
  );
  try {
    const options = { files: 4, linesPerFile: 8, seed: 42 };
    const manifest = await generateProject(first, options);
    assert.deepEqual(manifest, await generateProject(second, options));
    for (const relative of manifest.written) {
      const a = await fs.readFile(path.join(first, relative), "utf8");
      assert.equal(a, await fs.readFile(path.join(second, relative), "utf8"));
      for (const match of a.matchAll(/from "([^"]+)"/g)) {
        await fs.access(path.resolve(first, path.dirname(relative), match[1]));
      }
    }
    await assert.rejects(
      generateProject(first, { directories: 0 }),
      RangeError,
    );
  } finally {
    await Promise.all(
      [first, second].map((root) =>
        fs.rm(root, { recursive: true, force: true }),
      ),
    );
  }
});

test("benchmark measurement returns requested runs", async () => {
  let count = 0;
  const result = await measure(2, async () => ++count);
  assert.equal(count, 3);
  assert.equal(result.summary.runs, 2);
  assert.equal(result.lastValue, 3);
});
