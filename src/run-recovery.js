import path from "node:path";
import fs from "node:fs/promises";
import {
  listCleanupHistory,
  readCleanupHistorySnapshot,
} from "./cleanup-history.js";
import {
  isSafeProjectFile,
  isIncludedPath,
  withProjectWriteLock,
  writeAtomically,
} from "./cleaner.js";
import { loadConfig } from "./config.js";
import { beginTransaction } from "./transaction-journal.js";

async function readRun(root, runId) {
  const run = (await listCleanupHistory({ root })).find(
    (item) => item.id === runId,
  );
  if (!run) throw new Error("Unknown cleanup run.");
  const snapshots = [];
  for (const filePath of run.files) {
    if (
      filePath.includes("\\") ||
      filePath.includes(":") ||
      filePath.split("/").some((part) => /[. ]$/.test(part))
    )
      throw new Error("Ambiguous snapshot path.");
    const options = { root, runId, filePath };
    const original = await readCleanupHistorySnapshot({
      ...options,
      version: "original",
    });
    const formatted = await readCleanupHistorySnapshot({
      ...options,
      version: "formatted",
    });
    snapshots.push({ filePath, original, formatted });
  }
  return snapshots;
}
export async function verifyHistory({ root = process.cwd(), runId } = {}) {
  const runs = (await listCleanupHistory({ root })).filter(
    (item) => runId === undefined || runId === item.id,
  );
  if (runId !== undefined && !runs.length)
    throw new Error("Unknown cleanup run.");
  let files = 0;
  for (const run of runs) files += (await readRun(root, run.id)).length;
  return { runs: runs.length, files, snapshots: files * 2 };
}

export async function replayRun({
  root = process.cwd(),
  runId,
  direction,
  confirmed = false,
  write = writeAtomically,
} = {}) {
  if (confirmed !== true || !["undo", "redo"].includes(direction))
    throw new Error("Choose undo or redo and confirm using --yes.");
  root = path.resolve(root);
  return withProjectWriteLock(root, async () => {
    const snapshots = await readRun(root, runId);
    const prepared = [],
      written = [];
    async function guard(item, expected) {
      const config = await loadConfig(root);
      if (
        !config.enabled ||
        !isIncludedPath(item.filePath, config) ||
        !(await isSafeProjectFile(root, item.target)) ||
        !(await fs.readFile(item.target)).equals(Buffer.from(expected))
      )
        throw new Error("File changed, excluded or unsafe: " + item.filePath);
      return true;
    }
    for (const snapshot of snapshots) {
      const { filePath, original, formatted } = snapshot;
      const item = {
        filePath,
        target: path.resolve(root, filePath),
        before: direction === "undo" ? formatted : original,
        after: direction === "undo" ? original : formatted,
      };
      await guard(item, item.before);
      item.mode = (await fs.stat(item.target)).mode;
      prepared.push(item);
    }
    const transaction = await beginTransaction({
      root,
      items: prepared.map(({ target, before, after, mode }) => ({
        filePath: target,
        original: before,
        formatted: after,
        mode,
      })),
    });
    try {
      for (const item of prepared) {
        await guard(item, item.before);
        if (
          !(await write(item.target, item.after, item.mode, () =>
            guard(item, item.before),
          ))
        )
          throw new Error("Replacement refused.");
        written.push(item);
      }
    } catch (error) {
      const failures = [];
      for (const item of written.reverse()) {
        try {
          await guard(item, item.after);
          await writeAtomically(item.target, item.before, item.mode, () =>
            guard(item, item.after),
          );
        } catch {
          failures.push(item.filePath);
        }
      }
      if (failures.length === 0) await transaction.commit().catch(() => {});
      throw new Error(
        error.message +
          (failures.length
            ? " Rollback needs review: " +
              failures.join(", ") +
              ". Run `cleanser recover` to inspect the transaction journal."
            : " All previous writes rolled back."),
        { cause: error },
      );
    }
    await transaction.commit();
    return { direction, runId, files: written.map((item) => item.filePath) };
  });
}
