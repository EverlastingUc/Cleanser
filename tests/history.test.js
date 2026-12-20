import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  listBackups,
  listCleanupHistory,
  restoreBackup,
  restoreHistorySnapshot,
} from "../src/history.js";
import { cleanProject } from "../src/cleaner.js";
import { loadConfig } from "../src/config.js";

const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function withProject(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-history-"));
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
}

test("lists backups deterministically and restores the saved original atomically", async () => {
  await withProject(async (root) => {
    assert.deepEqual(await listBackups({ root }), []);
    await fs.mkdir(path.join(root, ".cleanser-backups", "src"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, ".cleanser-backups", "src", "sample.js"),
      "const value=1",
    );
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "src", "sample.js"),
      "const value = 1;\n",
    );

    assert.deepEqual(await listBackups({ root }), ["src/sample.js"]);
    const restored = await restoreBackup({ root, filePath: "src/sample.js" });
    assert.equal(restored.filePath, "src/sample.js");
    assert.equal(restored.bytes, Buffer.byteLength("const value=1"));
    assert.equal(
      await fs.readFile(path.join(root, "src", "sample.js"), "utf8"),
      "const value=1",
    );
    const leftovers = await fs.readdir(path.join(root, "src"));
    assert.deepEqual(leftovers, ["sample.js"]);
  });
});

test("restore rejects traversal, missing backups, and symlink backup roots", async (t) => {
  await withProject(async (root) => {
    await assert.rejects(
      restoreBackup({ root, filePath: "../outside.js" }),
      /must stay inside/,
    );
    await fs.writeFile(path.join(root, "sample.js"), "current");
    await fs.mkdir(path.join(root, ".cleanser-backups"));
    await assert.rejects(
      restoreBackup({ root, filePath: "sample.js" }),
      /Original backup does not exist/,
    );

    const target = path.join(root, "symlink-target");
    try {
      await fs.mkdir(target);
      await fs.rmdir(path.join(root, ".cleanser-backups"));
      await fs.symlink(target, path.join(root, ".cleanser-backups"), "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP", "UNKNOWN"].includes(error.code)) {
        t.skip("Directory symlinks are not available on this platform.");
        return;
      }
      throw error;
    }
    await assert.rejects(listBackups({ root }), /non-symlink directory/);
  });
});

test("restore CLI requires explicit confirmation before replacing a file", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, ".cleanser-backups"));
    await fs.writeFile(
      path.join(root, ".cleanser-backups", "sample.js"),
      "old",
    );
    await fs.writeFile(path.join(root, "sample.js"), "new");

    const preview = runCli(["restore", "sample.js"], root);
    assert.equal(preview.status, 1);
    assert.match(preview.stderr, /Re-run with "--yes"/);
    assert.equal(
      await fs.readFile(path.join(root, "sample.js"), "utf8"),
      "new",
    );

    const restored = runCli(["restore", "sample.js", "--yes"], root);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(
      await fs.readFile(path.join(root, "sample.js"), "utf8"),
      "old",
    );
  });
});

test("restore refuses to race an active Cleanser write operation", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, ".cleanser-backups"));
    await fs.writeFile(
      path.join(root, ".cleanser-backups", "sample.js"),
      "original",
    );
    await fs.writeFile(path.join(root, "sample.js"), "current");
    await fs.writeFile(
      path.join(root, ".cleanser.lock"),
      JSON.stringify({ pid: process.pid, startedAt: "test" }),
    );

    await assert.rejects(
      restoreBackup({ root, filePath: "sample.js" }),
      /Another Cleanser write operation holds \.cleanser\.lock/,
    );
    assert.equal(
      await fs.readFile(path.join(root, "sample.js"), "utf8"),
      "current",
    );
  });
});

test("cleanup runs keep versioned originals and formatted files across multiple writes", async () => {
  await withProject(async (root) => {
    const initialized = runCli(["init"], root);
    assert.equal(initialized.status, 0, initialized.stderr);
    const target = path.join(root, "sample.js");
    await fs.writeFile(target, "const value=1");
    const config = await loadConfig(root);

    await cleanProject({ root, config });
    const firstFormatted = await fs.readFile(target, "utf8");
    const [firstRun] = await listCleanupHistory({ root });
    assert.ok(firstRun);
    assert.equal(firstRun.fileCount, 1);

    await fs.writeFile(target, "const value=2");
    await cleanProject({ root, config });
    const secondFormatted = await fs.readFile(target, "utf8");
    const runs = await listCleanupHistory({ root });
    assert.equal(runs.length, 2);
    assert.ok(runs.some((run) => run.id === firstRun.id));
    assert.notEqual(firstFormatted, secondFormatted);

    const originalRestore = await restoreHistorySnapshot({
      root,
      filePath: "sample.js",
      runId: firstRun.id,
      version: "original",
    });
    assert.equal(originalRestore.version, "original");
    assert.equal(await fs.readFile(target, "utf8"), "const value=1");

    const formattedRestore = await restoreHistorySnapshot({
      root,
      filePath: "sample.js",
      runId: firstRun.id,
      version: "formatted",
    });
    assert.equal(formattedRestore.version, "formatted");
    assert.equal(await fs.readFile(target, "utf8"), firstFormatted);

    const historyOutput = runCli(["history", "--runs"], root);
    assert.equal(historyOutput.status, 0, historyOutput.stderr);
    assert.match(historyOutput.stdout, new RegExp(firstRun.id));

    const cliRestore = runCli(
      [
        "restore",
        "sample.js",
        "--run=" + firstRun.id,
        "--version=original",
        "--yes",
      ],
      root,
    );
    assert.equal(cliRestore.status, 0, cliRestore.stderr);
    assert.equal(await fs.readFile(target, "utf8"), "const value=1");
  });
});

test("cleanup history refuses a modified snapshot without changing the restore target", async () => {
  await withProject(async (root) => {
    const initialized = runCli(["init"], root);
    assert.equal(initialized.status, 0, initialized.stderr);
    const target = path.join(root, "sample.js");
    await fs.writeFile(target, "const value=1");
    const config = await loadConfig(root);
    await cleanProject({ root, config });

    const [run] = await listCleanupHistory({ root });
    assert.ok(run);
    const snapshot = path.join(
      root,
      ".cleanser-history",
      run.id,
      "original",
      "sample.js",
    );
    await fs.writeFile(snapshot, "tampered");
    await fs.writeFile(target, "leave this alone");

    await assert.rejects(
      restoreHistorySnapshot({
        root,
        filePath: "sample.js",
        runId: run.id,
        version: "original",
      }),
      /checksum mismatch/,
    );
    assert.equal(await fs.readFile(target, "utf8"), "leave this alone");
  });
});

test("read-only clean checks do not create per-run history", async () => {
  await withProject(async (root) => {
    const initialized = runCli(["init"], root);
    assert.equal(initialized.status, 0, initialized.stderr);
    await fs.writeFile(path.join(root, "sample.js"), "const value=1");
    const config = await loadConfig(root);
    await cleanProject({ root, config, write: false });
    assert.deepEqual(await listCleanupHistory({ root }), []);
  });
});

test("automatic snapshots record both UTF-8 hashes and byte counts", async () => {
  await withProject(async (root) => {
    const { createHash } = await import("node:crypto");
    assert.equal(runCli(["init"], root).status, 0);
    const original = 'const greeting="नमस्ते"';
    await fs.writeFile(path.join(root, "sample.js"), original);
    await cleanProject({ root, config: await loadConfig(root) });
    const [run] = await listCleanupHistory({ root });
    const directory = path.join(root, ".cleanser-history", run.id);
    const manifest = JSON.parse(
      await fs.readFile(path.join(directory, "manifest.json"), "utf8"),
    );
    const entry = manifest.files.find((file) => file.filePath === "sample.js");
    assert.ok(entry);
    for (const version of ["original", "formatted"]) {
      const content = await fs.readFile(
        path.join(directory, entry[version + "Path"]),
      );
      assert.equal(entry[version + "Bytes"], content.length);
      assert.equal(
        entry[version + "Sha256"],
        createHash("sha256").update(content).digest("hex"),
      );
      if (version === "original")
        assert.equal(content.toString("utf8"), original);
    }
    await fs.writeFile(path.join(directory, entry.formattedPath), "tampered");
    await assert.rejects(
      restoreHistorySnapshot({
        root,
        filePath: "sample.js",
        runId: run.id,
        version: "formatted",
      }),
      /checksum mismatch/,
    );
  });
});
