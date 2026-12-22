import { readIgnorePatterns, isIgnored } from "./ignore.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { auditProject } from "./project-audit.js";
import {
  isProtectedProjectPath,
  matchesPattern,
  withProjectWriteLock,
} from "./cleaner.js";
import { approvalStatus } from "./approval-policy.js";

const execute = promisify(execFile);
const STORE = ".cleanser-workspace-backups";
const MAX_BYTES = 16 * 1024 * 1024;
const FILE_RULES = new Set(["temporary-file", "backup-file", "log-file"]);
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function relativeName(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    /[\x00-\x1f\x7f:\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    value.startsWith("/") ||
    value
      .split("/")
      .some(
        (part) =>
          !part ||
          part === "." ||
          part === ".." ||
          part === STORE ||
          (process.platform === "win32" && /[. ]$/u.test(part)),
      )
  )
    throw new Error("Expected a safe project-relative path.");
  if (isProtectedProjectPath(value))
    throw new Error("Protected workspace path.");
  return value;
}

async function checkedPath(root, relative, expected) {
  const parts = relativeName(relative).split("/");
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    const stat = await fs.lstat(current);
    if (
      stat.isSymbolicLink() ||
      (index < parts.length - 1 && !stat.isDirectory())
    )
      throw new Error(
        "Symbolic links and non-directory parents are not allowed: " + relative,
      );
    if (
      index === parts.length - 1 &&
      (expected === "file" ? !stat.isFile() : !stat.isDirectory())
    )
      throw new Error("Unexpected file type: " + relative);
  }
  return current;
}

async function trackedPaths(root) {
  try {
    const { stdout } = await execute(
      "git",
      ["-C", root, "ls-files", "--cached", "-z", "--", "."],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
    );
    return new Set(stdout.split("\0").filter(Boolean));
  } catch (error) {
    if (error.code === 128 && /not a git repository/i.test(error.stderr ?? ""))
      return new Set();
    throw new Error(
      "Cannot verify Git tracking status; workspace cleanup refused.",
      { cause: error },
    );
  }
}
const digest = (data) => createHash("sha256").update(data).digest("hex");

export async function planWorkspaceCleanup({
  root = process.cwd(),
  config,
} = {}) {
  root = await fs.realpath(root);
  const tracked = await trackedPaths(root);
  const ignores = await readIgnorePatterns(root);
  const { findings } = await auditProject({ root });
  const candidates = [];
  for (const item of findings) {
    const directory = item.ruleId === "empty-directory";
    if (!directory && !FILE_RULES.has(item.ruleId)) continue;
    let relative;
    try {
      relative = relativeName(item.filePath);
    } catch {
      continue;
    }
    if (
      isProtectedProjectPath(relative, config) ||
      isIgnored(relative, ignores, matchesPattern) ||
      (config?.files?.exclude ?? []).some((pattern) =>
        matchesPattern(relative, pattern),
      ) ||
      (config &&
        !["APPROVE", "LEGACY"].includes(approvalStatus(config, relative))) ||
      [...tracked].some(
        (file) =>
          file === relative || (directory && file.startsWith(relative + "/")),
      )
    )
      continue;
    try {
      const absolute = await checkedPath(
        root,
        relative,
        directory ? "directory" : "file",
      );
      if (directory) {
        if ((await fs.readdir(absolute)).length) continue;
        candidates.push({
          path: relative,
          kind: "directory",
          ruleId: item.ruleId,
          mode: (await fs.lstat(absolute)).mode & 0o777,
        });
      } else {
        const stat = await fs.lstat(absolute);
        if (stat.size > MAX_BYTES) continue;
        const data = await fs.readFile(absolute);
        candidates.push({
          path: relative,
          kind: "file",
          ruleId: item.ruleId,
          size: data.length,
          sha256: digest(data),
        });
      }
    } catch {
      // A vanished or unsafe candidate is never eligible.
    }
  }
  return candidates.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

async function storeDirectory(root, create) {
  const directory = path.join(root, STORE);
  if (create)
    await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Unsafe workspace backup directory.");
  return directory;
}

async function restoreEntries(root, runDirectory, entries) {
  const restored = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    const relative = relativeName(entry.path);
    // Verify every parent without following symbolic links.
    const parent = path.posix.dirname(relative);
    if (parent !== ".") await checkedPath(root, parent, "directory");
    const target = path.join(root, relative);
    const existing = await fs.lstat(target).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (entry.kind === "directory") {
      if (existing && (!existing.isDirectory() || existing.isSymbolicLink()))
        throw new Error(
          "Restore would overwrite an existing path: " + relative,
        );
      if (!existing) {
        await fs.mkdir(target, { mode: entry.mode ?? 0o755 });
        restored.push(relative);
      }
      continue;
    }
    const backup = path.join(runDirectory, String(i) + ".bin");
    const stat = await fs.lstat(backup).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!stat) continue;
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > MAX_BYTES ||
      digest(await fs.readFile(backup)) !== entry.sha256
    )
      throw new Error("Workspace backup failed verification: " + relative);
    if (existing)
      throw new Error("Restore would overwrite an existing path: " + relative);
    await fs.link(backup, target); // Exclusive creation, never overwrite.
    await fs.unlink(backup);
    restored.push(relative);
  }
  return restored;
}

export async function applyWorkspaceCleanup({
  root = process.cwd(),
  config,
  approved = [],
  reviewedPlan,
} = {}) {
  if (!Array.isArray(approved) || !approved.length)
    throw new Error("Explicitly approve at least one candidate.");
  const names = approved.map(relativeName);
  if (new Set(names).size !== names.length)
    throw new Error("Duplicate approval path.");
  root = await fs.realpath(root);
  return withProjectWriteLock(root, async () => {
    const plan = await planWorkspaceCleanup({ root, config });
    const byPath = new Map(plan.map((entry) => [entry.path, entry]));
    const entries = names.map((name) => {
      const entry = byPath.get(name);
      if (!entry) throw new Error("Not an eligible cleanup candidate: " + name);
      return entry;
    });
    if (reviewedPlan) {
      const reviewed = new Map(
        reviewedPlan.map((entry) => [entry.path, entry]),
      );
      for (const entry of entries) {
        const previous = reviewed.get(entry.path);
        if (
          !previous ||
          previous.kind !== entry.kind ||
          previous.sha256 !== entry.sha256
        )
          throw new Error("Candidate changed since review: " + entry.path);
      }
    }
    const store = await storeDirectory(root, true);
    const runId = randomUUID();
    const runDirectory = path.join(store, runId);
    await fs.mkdir(runDirectory, { mode: 0o700 });
    await fs.writeFile(
      path.join(runDirectory, "manifest.json"),
      JSON.stringify({ version: 1, entries }, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    try {
      for (const [index, entry] of entries.entries()) {
        const absolute = await checkedPath(root, entry.path, entry.kind);
        if (entry.kind === "directory") await fs.rmdir(absolute);
        else {
          const stat = await fs.lstat(absolute);
          if (
            stat.size > MAX_BYTES ||
            digest(await fs.readFile(absolute)) !== entry.sha256
          )
            throw new Error("Candidate changed since review: " + entry.path);
          await fs.rename(
            absolute,
            path.join(runDirectory, String(index) + ".bin"),
          );
        }
      }
    } catch (error) {
      try {
        await restoreEntries(root, runDirectory, entries);
      } catch (rollback) {
        throw new Error(
          "Cleanup and rollback failed. Recover run " +
            runId +
            ": " +
            rollback.message,
          { cause: error },
        );
      }
      throw new Error("Cleanup rolled back: " + error.message, {
        cause: error,
      });
    }
    return { runId, removed: entries.map((entry) => entry.path) };
  });
}

export async function restoreWorkspaceCleanup({
  root = process.cwd(),
  runId,
} = {}) {
  if (!UUID.test(runId ?? ""))
    throw new Error("Invalid workspace cleanup run ID.");
  root = await fs.realpath(root);
  return withProjectWriteLock(root, async () => {
    const store = await storeDirectory(root, false);
    const runDirectory = await checkedPath(store, runId, "directory");
    const manifest = await checkedPath(runDirectory, "manifest.json", "file");
    if ((await fs.stat(manifest)).size > 1024 * 1024)
      throw new Error("Workspace manifest too large.");
    const data = JSON.parse(await fs.readFile(manifest, "utf8"));
    if (
      data.version !== 1 ||
      !Array.isArray(data.entries) ||
      data.entries.length > 10000 ||
      data.entries.some(
        (entry) =>
          !entry ||
          !["file", "directory"].includes(entry.kind) ||
          (entry.kind === "file" && !/^[a-f0-9]{64}$/.test(entry.sha256)),
      )
    )
      throw new Error("Invalid workspace manifest.");
    return {
      runId,
      restored: await restoreEntries(root, runDirectory, data.entries),
    };
  });
}
