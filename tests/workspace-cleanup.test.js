import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  planWorkspaceCleanup,
  applyWorkspaceCleanup,
  restoreWorkspaceCleanup,
} from "../src/workspace-cleanup.js";

const exec = promisify(execFile);
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-workspace-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "scratch.tmp"), "original");
  await fs.writeFile(path.join(root, "source.js"), "console.log(1);");
  await fs.mkdir(path.join(root, "empty"));
  return root;
}

test("preview is read-only and approved items can be quarantined and restored", async (t) => {
  const root = await fixture(t);
  const plan = await planWorkspaceCleanup({ root });
  assert.deepEqual(
    plan.map((x) => x.path),
    ["empty", "scratch.tmp"],
  );
  assert.equal(
    await fs.readFile(path.join(root, "scratch.tmp"), "utf8"),
    "original",
  );
  const result = await applyWorkspaceCleanup({
    root,
    approved: ["empty", "scratch.tmp"],
    reviewedPlan: plan,
  });
  await assert.rejects(fs.stat(path.join(root, "scratch.tmp")), {
    code: "ENOENT",
  });
  assert.equal(
    await fs.readFile(path.join(root, "source.js"), "utf8"),
    "console.log(1);",
  );
  const restored = await restoreWorkspaceCleanup({ root, runId: result.runId });
  assert.equal(restored.restored.length, 2);
  assert.equal(
    await fs.readFile(path.join(root, "scratch.tmp"), "utf8"),
    "original",
  );
  assert.ok((await fs.stat(path.join(root, "empty"))).isDirectory());
});

test("tracked, protected and unapproved paths cannot be removed", async (t) => {
  const root = await fixture(t);
  await exec("git", ["init", "-q"], { cwd: root });
  await exec("git", ["add", "scratch.tmp"], { cwd: root });
  const config = { safety: { protected_paths: ["empty"] }, approvals: {} };
  assert.deepEqual(await planWorkspaceCleanup({ root, config }), []);
  assert.ok(
    !(await planWorkspaceCleanup({ root })).some(
      (x) => x.path === "scratch.tmp",
    ),
  );
  await assert.rejects(
    applyWorkspaceCleanup({ root, approved: ["source.js"] }),
    /eligible/,
  );
  await assert.rejects(
    applyWorkspaceCleanup({ root, approved: ["../outside"] }),
    /safe/,
  );
  await assert.rejects(
    applyWorkspaceCleanup({ root, approved: [] }),
    /approve/,
  );
});

test("stale review and restore collisions preserve existing data", async (t) => {
  const root = await fixture(t);
  const plan = await planWorkspaceCleanup({ root });
  await fs.writeFile(path.join(root, "scratch.tmp"), "changed");
  await assert.rejects(
    applyWorkspaceCleanup({
      root,
      approved: ["scratch.tmp"],
      reviewedPlan: plan,
    }),
    /changed since review/,
  );
  const result = await applyWorkspaceCleanup({
    root,
    approved: ["scratch.tmp"],
  });
  await fs.writeFile(path.join(root, "scratch.tmp"), "new file");
  await assert.rejects(
    restoreWorkspaceCleanup({ root, runId: result.runId }),
    /overwrite/,
  );
  assert.equal(
    await fs.readFile(path.join(root, "scratch.tmp"), "utf8"),
    "new file",
  );
  await fs.unlink(path.join(root, "scratch.tmp"));
  await restoreWorkspaceCleanup({ root, runId: result.runId });
  assert.equal(
    await fs.readFile(path.join(root, "scratch.tmp"), "utf8"),
    "changed",
  );
});

test("symlinks and tampered backups are rejected", async (t) => {
  const root = await fixture(t);
  if (process.platform !== "win32")
    await fs.symlink("source.js", path.join(root, "link.tmp"));
  const plan = await planWorkspaceCleanup({ root });
  assert.ok(!plan.some((x) => x.path === "link.tmp"));
  const result = await applyWorkspaceCleanup({
    root,
    approved: ["scratch.tmp"],
  });
  await fs.writeFile(
    path.join(root, ".cleanser-workspace-backups", result.runId, "0.bin"),
    "tampered",
  );
  await assert.rejects(
    restoreWorkspaceCleanup({ root, runId: result.runId }),
    /verification/,
  );
});

test("CLI previews by default and requires explicit approval", async (t) => {
  const root = await fixture(t);
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      encoding: "utf8",
    });
  const preview = run("workspace-clean", "--format=json");
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).length, 2);
  assert.notEqual(run("workspace-clean", "--apply").status, 0);
  const applied = run("workspace-clean", "--apply", "--approve=scratch.tmp");
  assert.equal(applied.status, 0, applied.stderr);
  const id = applied.stdout.match(/--run=([a-f0-9-]+)/)[1];
  const restored = run("workspace-restore", "--run=" + id, "--apply");
  assert.equal(restored.status, 0, restored.stderr);
});

test("ignore files and configured exclusions remove candidates from the plan", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, ".cleanserignore"), "scratch.tmp\n");
  const plan = await planWorkspaceCleanup({
    root,
    config: { files: { exclude: ["empty"] } },
  });
  assert.deepEqual(plan, []);
});
