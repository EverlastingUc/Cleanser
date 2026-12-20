import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runRegression } from "../src/regression.js";
import { DEFAULT_CONFIG as config } from "../src/config.js";
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-regression-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.copyFile(
    new URL("../templates/cleanser.clns", import.meta.url),
    path.join(root, ".cleanser.clns"),
  );
  await fs.writeFile(
    path.join(root, "app.js"),
    "export function demo(){const neverUsed=42;}\n",
  );
  return root;
}
test("immutable regression histories track output and diagnostic changes without storing source", async (t) => {
  const root = await fixture(t);
  const run = (opts) => runRegression({ root, config, ...opts });
  const target = path.join(root, ".cleanser-regression.default.json");
  assert.equal((await run()).status, "missing");
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  assert.equal((await run({ create: true })).status, "created");
  const stored = await fs.readFile(target, "utf8");
  assert.doesNotMatch(stored, /neverUsed/);
  assert.deepEqual(
    JSON.parse(stored).files["app.js"].diagnostics.map((d) => d.slice(0, 4)),
    [["missing-function-documentation", "info", 1, 17]],
  );
  assert.equal((await run()).status, "matched");
  await assert.rejects(run({ create: true }), /already exists/);
  await fs.writeFile(path.join(root, "app.js"), "export const used=0;\n");
  await fs.writeFile(path.join(root, "file.js"), "export {};\n");
  assert.deepEqual(
    (await run()).differences.map((d) => d.status),
    ["format", "diagnostics", "added"],
  );
  assert.equal(
    (await run({ baseline: "next", create: true })).status,
    "created",
  );
  assert.equal((await run({ baseline: "next" })).status, "matched");
  await fs.unlink(path.join(root, "app.js"));
  assert.deepEqual(
    (await run()).differences.map((d) => d.status),
    ["removed", "added"],
  );
  assert.equal(await fs.readFile(target, "utf8"), stored);
  await fs.writeFile(target, stored.replace("app.js", "old.js"));
  await assert.rejects(run(), /integrity/);
  await assert.rejects(run({ baseline: "../unsafe", create: true }), /Invalid/);
  await assert.rejects(
    run({
      config: {
        ...config,
        safety: { protected_paths: [".cleanser-regression.*"] },
      },
    }),
    /protected/,
  );
});
test("regression CLI compares historical baselines in CI without implicit updates", async (t) => {
  const cwd = await fixture(t);
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/cli.js", import.meta.url)),
        "regression",
        "--baseline=ci",
        "--format=json",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    );
  const create = run("--create");
  assert.equal(create.status, 0, create.stdout + create.stderr);
  assert.equal(JSON.parse(run().stdout).status, "matched");
  await fs.writeFile(
    path.join(cwd, "app.js"),
    "export function demo(){const neverUsed=43;}\n",
  );
  const result = run();
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).status, "mismatch");
  assert.equal(JSON.parse(run("--create").stdout).status, "error");
  assert.equal(run("--baseline=duplicate").status, 1);
});

test("unsafe baselines and failed fixture formatting leave no replacement or partial baseline", async (t) => {
  const root = await fixture(t);
  const target = path.join(root, ".cleanser-regression.default.json");
  await fs.mkdir(target);
  await assert.rejects(
    runRegression({ config, root, create: true }),
    /regular/,
  );
  await fs.rmdir(target);
  await fs.writeFile(path.join(root, "app.js"), "let = ;");
  await assert.rejects(runRegression({ config, root, create: true }));
  await assert.rejects(fs.stat(target), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(root, "app.js"), "utf8"), "let = ;");
});
