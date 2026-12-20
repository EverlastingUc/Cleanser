import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isSafeProjectFile,
  withProjectWriteLock,
  writeAtomically,
} from "./cleaner.js";
import {
  discardTransaction,
  hashText,
  readTransaction,
} from "./transaction-journal.js";

const DIRECTIONS = new Set(["rollback", "forward"]);
const TEMPORARY_SUFFIX = /\.cleanser-tmp-[0-9a-f-]{36}$/iu;

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function readLock(root) {
  const lockPath = path.join(root, ".cleanser.lock");
  let raw;
  try {
    raw = await fs.readFile(lockPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const info = JSON.parse(raw);
    return { lockPath, info: info && typeof info === "object" ? info : {} };
  } catch {
    return { lockPath, info: {} };
  }
}

/**
 * A lock left by a dead process on this machine is the only lock recovery may
 * remove. Anything ambiguous (live pid, other host, unreadable owner) is left
 * for the person to resolve by hand.
 */
async function clearStaleLock(root) {
  const lock = await readLock(root);
  if (!lock) return false;
  const { pid, host } = lock.info;
  const sameHost = host === undefined || host === os.hostname();
  if (!Number.isInteger(pid) || !sameHost) {
    throw new Error(
      "Cannot tell whether .cleanser.lock is stale. Confirm no Cleanser process is running, remove it, and run recovery again.",
    );
  }
  if (isProcessAlive(pid)) {
    throw new Error(
      `Cleanser process ${pid} still holds .cleanser.lock; wait for it to finish.`,
    );
  }
  await fs.rm(lock.lockPath, { force: true });
  return true;
}

async function classify(root, entry) {
  const target = path.resolve(root, entry.file);
  if (!(await isSafeProjectFile(root, entry.file))) {
    const exists = await fs.lstat(target).catch(() => null);
    return { target, state: exists ? "unsafe" : "missing" };
  }
  const current = hashText(await fs.readFile(target, "utf8"));
  if (current === entry.beforeHash) return { target, state: "untouched" };
  if (current === entry.afterHash) return { target, state: "written" };
  return { target, state: "diverged" };
}

async function removeTemporaryFiles(target) {
  const directory = path.dirname(target);
  const prefix = path.basename(target);
  for (const name of await fs.readdir(directory).catch(() => [])) {
    if (name.startsWith(`${prefix}.`) && TEMPORARY_SUFFIX.test(name)) {
      await fs.rm(path.join(directory, name), { force: true });
    }
  }
}

export async function inspectTransaction({ root = process.cwd() } = {}) {
  root = path.resolve(root);
  const transaction = await readTransaction(root);
  const lock = await readLock(root);
  const lockStatus = lock
    ? {
        pid: lock.info.pid ?? null,
        alive: Number.isInteger(lock.info.pid)
          ? isProcessAlive(lock.info.pid)
          : null,
      }
    : null;

  if (!transaction) return { pending: false, lock: lockStatus, files: [] };
  if (transaction.incomplete) {
    return { pending: true, incomplete: true, lock: lockStatus, files: [] };
  }
  const files = [];
  for (const entry of transaction.entries) {
    files.push({
      filePath: entry.file,
      state: (await classify(root, entry)).state,
    });
  }
  return {
    pending: true,
    incomplete: false,
    id: transaction.id,
    startedAt: transaction.startedAt,
    pid: transaction.pid,
    lock: lockStatus,
    files,
  };
}

/**
 * Resolves an interrupted multi-file write. A file is only ever changed when
 * its current bytes still match the journal exactly, so edits made after the
 * crash are never overwritten; those files are reported and left alone.
 */
export async function recoverTransaction({
  root = process.cwd(),
  direction,
  confirmed = false,
  discard = false,
  write = writeAtomically,
} = {}) {
  if (confirmed !== true || (!discard && !DIRECTIONS.has(direction))) {
    throw new Error(
      "Choose rollback, forward or discard and confirm using --yes.",
    );
  }
  root = path.resolve(root);
  const clearedLock = await clearStaleLock(root);

  return withProjectWriteLock(root, async () => {
    const transaction = await readTransaction(root);
    if (!transaction) {
      return {
        recovered: false,
        clearedLock,
        reason: "no pending transaction",
      };
    }
    if (transaction.incomplete) {
      await discardTransaction(root);
      return { recovered: true, clearedLock, incomplete: true, files: [] };
    }
    if (discard) {
      await discardTransaction(root);
      return { recovered: true, clearedLock, discarded: true, files: [] };
    }

    const forward = direction === "forward";
    const settled = forward ? "written" : "untouched";
    const [expected, text] = forward
      ? ["beforeHash", "afterText"]
      : ["afterHash", "beforeText"];
    const changed = [];
    const conflicts = [];
    const entries = forward
      ? transaction.entries
      : [...transaction.entries].reverse();

    for (const entry of entries) {
      const { target, state } = await classify(root, entry);
      await removeTemporaryFiles(target);
      if (state === settled) continue;
      if (state !== (forward ? "untouched" : "written")) {
        conflicts.push({ filePath: entry.file, state });
        continue;
      }
      const matches = async () =>
        (await isSafeProjectFile(root, entry.file)) &&
        hashText(await fs.readFile(target, "utf8")) === entry[expected];
      try {
        if (!(await write(target, entry[text], entry.mode, matches))) {
          throw new Error("replacement refused");
        }
        changed.push(entry.file);
      } catch (error) {
        conflicts.push({
          filePath: entry.file,
          state: "failed",
          error: error.message,
        });
      }
    }

    if (conflicts.length === 0) await discardTransaction(root);
    return {
      recovered: conflicts.length === 0,
      clearedLock,
      direction,
      id: transaction.id,
      files: changed,
      conflicts,
    };
  });
}
