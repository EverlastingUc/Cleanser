import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createBaseline,
  readBaseline,
  baselineFilter,
} from "../src/diagnostic-baseline.js";
import { readIgnorePatterns, isIgnored, ignoredLines } from "../src/ignore.js";
import { matchesPattern } from "../src/cleaner.js";
import ts from "typescript";
const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-adoption-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("ignore patterns match directories and basenames without traversal", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(
    path.join(root, ".cleanserignore"),
    "# generated\nbuild/\n*.generated.js\n",
  );
  const patterns = await readIgnorePatterns(root);
  assert.equal(isIgnored("build/a.js", patterns, matchesPattern), true);
  assert.equal(isIgnored("src/a.generated.js", patterns, matchesPattern), true);
  assert.equal(isIgnored("src/a.js", patterns, matchesPattern), false);
  await fs.writeFile(path.join(root, ".cleanserignore"), "../outside");
  await assert.rejects(readIgnorePatterns(root), /Unsupported/);
});

test("inline directives recognize comments and optional rule IDs", () => {
  const lines = ignoredLines(
    '// cleanser-ignore-next-line hardcoded-password\nconst password = "secret";\nconst s = "// cleanser-ignore-next-line";',
    ts,
    "a.js",
  );
  assert.deepEqual([...lines.get(2)], ["hardcoded-password"]);
  assert.equal(lines.size, 1);
});

test("baseline consumes occurrences and refuses overwrite", async (t) => {
  const root = await fixture(t);
  const finding = {
    filePath: "a.js",
    ruleId: "x",
    line: 1,
    column: 2,
    message: "issue",
  };
  await createBaseline(root, [finding]);
  await assert.rejects(createBaseline(root, [finding]), { code: "EEXIST" });
  const include = baselineFilter(await readBaseline(root));
  assert.equal(include(finding), false);
  assert.equal(include(finding), true);
  assert.equal(include({ ...finding, line: 2 }), true);
});

test("CLI initializes, excludes ignored files and records baseline", async (t) => {
  const root = await fixture(t);
  const invoke = (...args) =>
    run(process.execPath, [cli, ...args], { cwd: root });
  await invoke("init");
  await fs.writeFile(
    path.join(root, "a.js"),
    'const password = "verysecret123";\n',
  );
  await fs.writeFile(path.join(root, ".cleanserignore"), "a.js\n");
  const ignored = await invoke("analyze", "--format=json");
  assert.deepEqual(JSON.parse(ignored.stdout), []);
  await fs.unlink(path.join(root, ".cleanserignore"));
  const raw = await invoke("analyze", "--format=json").catch((error) => error);
  assert.ok(
    JSON.parse(raw.stdout).some(
      (finding) => finding.ruleId === "hardcoded-password",
    ),
  );
  await fs.writeFile(
    path.join(root, "a.js"),
    '// cleanser-ignore-next-line hardcoded-password\nconst password = "verysecret123";\n',
  );
  const suppressed = await invoke("analyze", "--format=json");
  assert.deepEqual(JSON.parse(suppressed.stdout), []);
  await fs.writeFile(
    path.join(root, "a.js"),
    'const password = "verysecret123";\n',
  );
  await invoke("baseline");
  const after = await invoke("analyze", "--format=json");
  assert.deepEqual(JSON.parse(after.stdout), []);
  await invoke("clean", "--dry-run");
  assert.equal(
    await fs.readFile(path.join(root, "a.js"), "utf8"),
    'const password = "verysecret123";\n',
  );
});

test("provider token scanner checks format and entropy", async () => {
  const { isProviderToken } = await import("../src/secret-patterns.js");
  assert.equal(
    isProviderToken("ghp_" + "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
    true,
  );
  assert.equal(isProviderToken("ghp_" + "a".repeat(36)), false);
  assert.equal(isProviderToken("ordinary text"), false);
});
