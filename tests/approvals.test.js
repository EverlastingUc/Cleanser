import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { approvalStatus } from "../src/approval-policy.js";
import { setFileApproval, listFileApprovals } from "../src/approvals.js";
import { cleanProject, withProjectWriteLock } from "../src/cleaner.js";
import { startWatcher } from "../src/watcher.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const exec = promisify(execFile);
const raw = "const value=1";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function project(t, config = "cleanser:\n  approvals: {}\n") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-approval-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, ".cleanser.clns"), config);
  return root;
}

async function until(predicate) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(30);
  }
  assert.fail("Timed out waiting for approval watcher event.");
}

test("approval policy is opt-in, validates literal paths and merges inherited settings", async (t) => {
  const root = await project(
    t,
    "cleanser:\n  extends: base.yml\n  approvals:\n    ./src/a.js: DECLINE\n",
  );
  await fs.writeFile(
    path.join(root, "base.yml"),
    "cleanser:\n  approvals:\n    src/a.js: APPROVE\n    b.js: APPROVE\n",
  );
  const config = await loadConfig(root);
  assert.equal(approvalStatus(config, "src/a.js"), "DECLINE");
  assert.equal(approvalStatus(config, "b.js"), "APPROVE");
  assert.equal(approvalStatus(config, "c.js"), "UNDECIDED");
  for (const invalid of [
    "    a.js: YES",
    "    ../a.js: APPROVE",
    "    /a.js: APPROVE",
    "    C:/a.js: APPROVE",
    "    '*.js': APPROVE",
    "    a.js: APPROVE\n    ./a.js: DECLINE",
  ]) {
    await fs.writeFile(
      path.join(root, ".cleanser.clns"),
      "cleanser:\n  approvals:\n" + invalid + "\n",
    );
    await assert.rejects(loadConfig(root), /approval/i);
  }
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  version: 1\n",
  );
  assert.equal(approvalStatus(await loadConfig(root), "a.js"), "LEGACY");
});

test("commands preserve YAML comments, update decisions, and optionally format only the approved file", async (t) => {
  const root = await project(
    t,
    "# Keep comment\ncleanser:\n  trigger: onSave # Keep inline\n",
  );
  await fs.writeFile(path.join(root, "a.js"), raw);
  await fs.writeFile(path.join(root, "b.js"), raw);
  await exec(process.execPath, [cli, "decline", "b.js"], { cwd: root });
  await exec(process.execPath, [cli, "approve", "a.js", "--format"], {
    cwd: root,
  });
  assert.notEqual(await fs.readFile(path.join(root, "a.js"), "utf8"), raw);
  assert.equal(await fs.readFile(path.join(root, "b.js"), "utf8"), raw);
  const configText = await fs.readFile(
    path.join(root, ".cleanser.clns"),
    "utf8",
  );
  assert.match(configText, /# Keep comment/);
  assert.match(configText, /# Keep inline/);
  const { stdout } = await exec(process.execPath, [cli, "status"], {
    cwd: root,
  });
  assert.match(stdout, /APPROVE  a.js/);
  assert.match(stdout, /DECLINE  b.js/);
  await assert.rejects(exec(process.execPath, [cli, "approve"], { cwd: root }));
  await assert.rejects(setFileApproval(root, "../outside.js", "APPROVE"));
  await fs.unlink(path.join(root, "a.js"));
  assert.equal(
    (await listFileApprovals(root)).find((entry) => entry.file === "a.js")
      .available,
    false,
  );
});

test("approval commands support JSON and reject links or excluded files", async (t) => {
  const root = await project(t);
  await fs.unlink(path.join(root, ".cleanser.clns"));
  await fs.writeFile(
    path.join(root, ".cleanser.json"),
    JSON.stringify({ cleanser: { trigger: "onSave" } }),
  );
  await fs.writeFile(path.join(root, "a.js"), raw);
  await setFileApproval(root, "a.js", "APPROVE");
  assert.equal(
    JSON.parse(await fs.readFile(path.join(root, ".cleanser.json"), "utf8"))
      .cleanser.approvals["a.js"],
    "APPROVE",
  );
  await fs.mkdir(path.join(root, "node_modules"));
  await fs.writeFile(path.join(root, "node_modules", "hidden.js"), raw);
  await assert.rejects(
    setFileApproval(root, "node_modules/hidden.js", "APPROVE"),
  );
  if (process.platform !== "win32") {
    await fs.symlink(path.join(root, "a.js"), path.join(root, "link.js"));
    await assert.rejects(setFileApproval(root, "link.js", "APPROVE"));
  }
});

test("watcher formats approved saves only and reloads terminal decisions without restarting", async (t) => {
  const root = await project(
    t,
    "cleanser:\n  approvals:\n    a.js: APPROVE\n    b.js: DECLINE\n",
  );
  const events = [];
  const watcher = startWatcher({
    root,
    config: await loadConfig(root),
    pollIntervalMs: 50,
    onEvent: (event) => events.push(event),
  });
  try {
    await until(() => events.some((e) => e.type === "ready"));
    for (const file of ["a.js", "b.js", "c.js"])
      await fs.writeFile(path.join(root, file), raw);
    await until(
      () =>
        events.some((e) => e.type === "formatted" && e.filePath === "a.js") &&
        events.some((e) => e.type === "skipped" && e.filePath === "b.js") &&
        events.some((e) => e.type === "skipped" && e.filePath === "c.js"),
    );
    assert.equal(await fs.readFile(path.join(root, "b.js"), "utf8"), raw);
    assert.equal(await fs.readFile(path.join(root, "c.js"), "utf8"), raw);
    await assert.rejects(
      fs.access(path.join(root, ".cleanser-backups", "b.js")),
    );
    await setFileApproval(root, "b.js", "APPROVE");
    await until(() => events.some((e) => e.type === "config-reloaded"));
    assert.equal(await fs.readFile(path.join(root, "b.js"), "utf8"), raw);
    await fs.writeFile(path.join(root, "b.js"), "const value=2");
    await until(() =>
      events.some((e) => e.type === "formatted" && e.filePath === "b.js"),
    );
    await setFileApproval(root, "a.js", "DECLINE");
    await fs.writeFile(path.join(root, "a.js"), "const value=3");
    await until(() =>
      events.some((e) => e.type === "skipped" && e.filePath === "a.js"),
    );
    assert.equal(
      await fs.readFile(path.join(root, "a.js"), "utf8"),
      "const value=3",
    );
    await fs.writeFile(
      path.join(root, ".cleanser.clns"),
      "cleanser:\n  approvals: invalid\n",
    );
    await until(() => events.some((e) => e.type === "error"));
    await fs.writeFile(path.join(root, "b.js"), "const value=4");
    await delay(200);
    assert.equal(
      await fs.readFile(path.join(root, "b.js"), "utf8"),
      "const value=4",
    );
  } finally {
    watcher.close();
    await watcher.closed;
  }
});

test("automatic write rechecks approval and newer file content before replacement", async (t) => {
  const root = await project(t, "cleanser:\n  approvals:\n    a.js: APPROVE\n");
  const file = path.join(root, "a.js");
  await fs.writeFile(file, raw);
  const config = await loadConfig(root);
  let reads = 0;
  const results = await cleanProject({
    root,
    config,
    automatic: true,
    refreshConfig: async () => {
      if (++reads === 2)
        await fs.writeFile(
          path.join(root, ".cleanser.clns"),
          "cleanser:\n  approvals:\n    a.js: DECLINE\n",
        );
      return loadConfig(root);
    },
  });
  assert.equal(results[0].status, "skipped");
  assert.equal(await fs.readFile(file, "utf8"), raw);
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  approvals:\n    a.js: APPROVE\n",
  );
  reads = 0;
  const next = await cleanProject({
    root,
    config,
    automatic: true,
    refreshConfig: async () => {
      if (++reads === 2) await fs.writeFile(file, "const newer=2");
      return loadConfig(root);
    },
  });
  assert.equal(next[0].status, "skipped");
  assert.equal(await fs.readFile(file, "utf8"), "const newer=2");
});

test("approval watcher check mode never writes, and renamed files need their own approval", async (t) => {
  const root = await project(t, "cleanser:\n  approvals:\n    a.js: APPROVE\n");
  const events = [];
  const watcher = startWatcher({
    root,
    config: await loadConfig(root),
    checkOnly: true,
    pollIntervalMs: 50,
    onEvent: (event) => events.push(event),
  });
  try {
    await until(() => events.some((e) => e.type === "ready"));
    await fs.writeFile(path.join(root, "a.js"), raw);
    await until(() =>
      events.some(
        (e) => e.type === "needs-formatting" && e.filePath === "a.js",
      ),
    );
    assert.equal(await fs.readFile(path.join(root, "a.js"), "utf8"), raw);
    await fs.rename(path.join(root, "a.js"), path.join(root, "renamed.js"));
    await until(() =>
      events.some(
        (e) =>
          e.type === "skipped" &&
          e.filePath === "renamed.js" &&
          e.message.includes("UNDECIDED"),
      ),
    );
    assert.equal(await fs.readFile(path.join(root, "renamed.js"), "utf8"), raw);
    await assert.rejects(fs.access(path.join(root, ".cleanser-backups")));
  } finally {
    watcher.close();
    await watcher.closed;
  }
});

test("terminal approval mode formats simple HTML and CSS while preserving unverified HTML", async (t) => {
  const root = await project(
    t,
    "cleanser:\n  approvals:\n    index.html: APPROVE\n    style.css: APPROVE\n    unsafe.html: APPROVE\n    script.js: APPROVE\n",
  );
  const files = {
    "index.html": '<div   id="a">Hello</div>\n',
    "style.css": "body{color:blue}",
    "unsafe.html": "<div>Hello</div>",
    "script.js": raw,
  };
  for (const [file, source] of Object.entries(files))
    await fs.writeFile(path.join(root, file), source);
  const results = await cleanProject({
    root,
    config: await loadConfig(root),
    automatic: true,
  });
  for (const file of ["index.html", "style.css", "script.js"]) {
    assert.equal(
      results.find((r) => r.filePath === path.join(root, file)).status,
      "cleaned",
    );
    assert.notEqual(
      await fs.readFile(path.join(root, file), "utf8"),
      files[file],
    );
  }
  assert.equal(
    results.find((r) => r.filePath === path.join(root, "unsafe.html")).status,
    "skipped",
  );
  assert.equal(
    await fs.readFile(path.join(root, "unsafe.html"), "utf8"),
    files["unsafe.html"],
  );
});

test("web AST verification still detects changes to HTML text, CSS values and comments", async () => {
  const { compareAstEquivalence } = await import("../src/cleaner.js");
  const { DEFAULT_CONFIG } = await import("../src/config.js");
  for (const [file, before, after] of [
    ["index.html", "<div>a</div>\n", "<div>b</div>\n"],
    [
      "index.html",
      "<span>a</span><span>b</span>\n",
      "<span>a</span> <span>b</span>\n",
    ],
    ["style.css", "a{color:red}", "a{color:blue}"],
    ["style.css", "a{/* original */color:red}", "a{/* changed */color:red}"],
  ])
    assert.equal(
      (await compareAstEquivalence(before, after, file, DEFAULT_CONFIG))
        .equivalent,
      false,
    );
});

test("status lists portable nested paths and never aliases unrepresentable POSIX filenames", async (t) => {
  const root = await project(
    t,
    "cleanser:\n  approvals:\n    src/a.js: APPROVE\n",
  );
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(path.join(root, "src", "a.js"), raw);
  await setFileApproval(root, "src\\a.js", "DECLINE");
  if (process.platform === "win32") {
    assert.equal(approvalStatus(await loadConfig(root), "SRC/A.JS"), "DECLINE");
    await assert.rejects(
      setFileApproval(root, "src/a.js.", "APPROVE"),
      /aliases/,
    );
  } else {
    await fs.writeFile(path.join(root, "src\\a.js"), raw);
    await fs.writeFile(path.join(root, "odd?.js"), raw);
  }
  const entries = await listFileApprovals(root);
  assert.deepEqual(
    entries.find((e) => e.file === "src/a.js"),
    { file: "src/a.js", status: "DECLINE", available: true },
  );
  if (process.platform !== "win32") {
    for (const file of ["src\\a.js", "odd?.js"])
      assert.deepEqual(
        entries.find((e) => e.file === file),
        { file, status: "UNDECIDED", available: true },
      );
  }
});

test(
  "automatic changed-file selection does not alias literal POSIX backslashes",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await project(
      t,
      "cleanser:\n  approvals:\n    src/a.js: APPROVE\n",
    );
    await fs.mkdir(path.join(root, "src"));
    const approved = path.join(root, "src", "a.js");
    const literal = "src\\a.js";
    await fs.writeFile(approved, raw);
    await fs.writeFile(path.join(root, literal), raw);
    const results = await cleanProject({
      root,
      config: await loadConfig(root),
      automatic: true,
      changedFiles: [literal],
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].status, "skipped");
    assert.equal(await fs.readFile(approved, "utf8"), raw);
  },
);
test("CLI rejects extra approval options and reports an unverified immediate format as failed", async (t) => {
  const root = await project(t);
  await fs.writeFile(path.join(root, "unsafe.html"), "<div>Hello</div>");
  for (const args of [
    ["status", "extra"],
    ["decline", "unsafe.html", "--format"],
    ["approve", "unsafe.html", "--format", "--format"],
    ["approve", "--unknown"],
  ]) {
    await assert.rejects(
      exec(process.execPath, [cli, ...args], { cwd: root }),
      /Invalid arguments/,
    );
  }
  await assert.rejects(
    exec(process.execPath, [cli, "approve", "unsafe.html", "--format"], {
      cwd: root,
    }),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /skipped/);
      return true;
    },
  );
  assert.equal(
    approvalStatus(await loadConfig(root), "unsafe.html"),
    "APPROVE",
  );
  assert.equal(
    await fs.readFile(path.join(root, "unsafe.html"), "utf8"),
    "<div>Hello</div>",
  );
});

test("watcher recovers pending saves after config conflicts and project locks", async (t) => {
  const root = await project(t, "cleanser:\n  extends: base.yml\n");
  const base = path.join(root, "base.yml");
  const file = path.join(root, "a.js");
  const events = [];
  await fs.writeFile(base, "cleanser:\n  approvals:\n    a.js: APPROVE\n");
  const watcher = startWatcher({
    root,
    config: await loadConfig(root),
    pollIntervalMs: 50,
    onEvent: (e) => events.push(e),
  });
  const count = (type) =>
    events.filter((e) => e.type === type && e.filePath === "a.js").length;
  try {
    await until(() => events.some((e) => e.type === "ready"));
    const conflicting = path.join(root, ".cleanser.json");
    await fs.writeFile(conflicting, '{"cleanser":{}}');
    await until(() => events.some((e) => e.type === "error"));
    await fs.writeFile(file, raw);
    await delay(200);
    assert.equal(await fs.readFile(file, "utf8"), raw);
    await fs.unlink(conflicting);
    await until(() => count("formatted") === 1);
    await delay(150);
    assert.equal(count("formatted"), 1);
    await withProjectWriteLock(root, async () => {
      await fs.writeFile(file, "const value=2");
      await until(() =>
        events.some(
          (e) =>
            e.type === "error" && e.message.includes("holds .cleanser.lock"),
        ),
      );
      assert.equal(await fs.readFile(file, "utf8"), "const value=2");
    });
    await until(() => count("formatted") === 2);
    const reloads = events.filter((e) => e.type === "config-reloaded").length;
    await fs.writeFile(base, "cleanser:\n  approvals:\n    a.js: DECLINE\n");
    await until(
      () => events.filter((e) => e.type === "config-reloaded").length > reloads,
    );
    await fs.writeFile(file, "const value=3");
    await until(() => count("skipped") === 1);
    assert.equal(await fs.readFile(file, "utf8"), "const value=3");
  } finally {
    watcher.close();
    await watcher.closed;
  }
});
