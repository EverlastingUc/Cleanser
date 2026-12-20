import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const JOURNAL_DIRECTORY = ".cleanser-journal";

const MANIFEST_NAME = "transaction.json";
const SCHEMA_VERSION = 1;
const BLOB_NAME = /^\d{1,6}\.(?:before|after)$/u;
const HASH = /^[0-9a-f]{64}$/u;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function hashText(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function journalPath(root) {
  return path.join(path.resolve(root), JOURNAL_DIRECTORY);
}

async function writeDurably(target, content, mode = 0o600) {
  const handle = await fs.open(target, "wx", mode);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory) {
  // Directory handles cannot be fsynced on every platform; best effort only.
  const handle = await fs.open(directory, "r").catch(() => null);
  if (!handle) return;
  try {
    await handle.sync();
  } catch {
    // ignored: durability of the rename is then up to the filesystem
  } finally {
    await handle.close();
  }
}

function toPosix(root, absolute) {
  return path.relative(root, absolute).split(path.sep).join("/");
}

function isSafeRelativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.includes("\\") &&
    !value.includes(":") &&
    !value.includes("\0") &&
    !path.posix.isAbsolute(value) &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

/**
 * Records every pending file replacement before the first project file is
 * touched. The manifest is renamed into place last, so a directory without a
 * manifest means the transaction never started writing and is safe to discard.
 */
export async function beginTransaction({ root, items }) {
  const absoluteRoot = path.resolve(root);
  const directory = journalPath(absoluteRoot);
  if (await fs.lstat(directory).catch(() => null)) {
    throw new Error(
      "An unfinished Cleanser transaction exists in .cleanser-journal. " +
        "Inspect it with `cleanser recover`, then resolve it before writing again.",
    );
  }

  const id = randomUUID();
  const entries = [];
  await fs.mkdir(directory, { mode: 0o700 });
  try {
    for (const [index, item] of items.entries()) {
      const file = toPosix(absoluteRoot, item.filePath);
      if (!isSafeRelativePath(file)) {
        throw new Error(`Cannot journal a path outside the project: ${file}`);
      }
      await writeDurably(
        path.join(directory, `${index}.before`),
        item.original,
      );
      await writeDurably(
        path.join(directory, `${index}.after`),
        item.formatted,
      );
      entries.push({
        file,
        mode: item.mode & 0o777,
        beforeHash: hashText(item.original),
        afterHash: hashText(item.formatted),
        before: `${index}.before`,
        after: `${index}.after`,
      });
    }

    const manifest = {
      version: SCHEMA_VERSION,
      id,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      entries,
    };
    const staging = path.join(directory, `${MANIFEST_NAME}.${id}.tmp`);
    await writeDurably(staging, JSON.stringify(manifest, null, 2));
    await fs.rename(staging, path.join(directory, MANIFEST_NAME));
    await syncDirectory(directory);
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  return {
    id,
    commit: () => fs.rm(directory, { recursive: true, force: true }),
  };
}

/**
 * Loads and validates the pending transaction. Returns null when none exists,
 * `{ incomplete: true }` when the journal never reached its commit point, and
 * throws when the journal exists but cannot be trusted.
 */
export async function readTransaction(root) {
  const directory = journalPath(root);
  const stats = await fs.lstat(directory).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stats) return null;
  if (!stats.isDirectory()) {
    throw new Error(".cleanser-journal is not a directory; refusing to guess.");
  }

  let manifest;
  try {
    manifest = JSON.parse(
      await fs.readFile(path.join(directory, MANIFEST_NAME), "utf8"),
    );
  } catch (error) {
    if (error.code === "ENOENT") return { incomplete: true, directory };
    throw new Error("The transaction journal manifest is unreadable.", {
      cause: error,
    });
  }

  if (
    manifest?.version !== SCHEMA_VERSION ||
    !UUID.test(manifest.id ?? "") ||
    !Array.isArray(manifest.entries) ||
    manifest.entries.length === 0
  ) {
    throw new Error("The transaction journal manifest is invalid.");
  }

  const seen = new Set();
  const entries = [];
  for (const entry of manifest.entries) {
    const valid =
      isSafeRelativePath(entry?.file) &&
      !seen.has(entry.file) &&
      Number.isInteger(entry.mode) &&
      HASH.test(entry.beforeHash ?? "") &&
      HASH.test(entry.afterHash ?? "") &&
      BLOB_NAME.test(entry.before ?? "") &&
      BLOB_NAME.test(entry.after ?? "");
    if (!valid)
      throw new Error("The transaction journal has an invalid entry.");
    seen.add(entry.file);

    const [before, after] = await Promise.all(
      [entry.before, entry.after].map((name) =>
        fs.readFile(path.join(directory, name), "utf8"),
      ),
    ).catch((error) => {
      throw new Error("A transaction journal snapshot is missing.", {
        cause: error,
      });
    });
    if (
      hashText(before) !== entry.beforeHash ||
      hashText(after) !== entry.afterHash
    ) {
      throw new Error(
        `Journal snapshot for ${entry.file} failed its checksum.`,
      );
    }
    entries.push({ ...entry, beforeText: before, afterText: after });
  }

  return {
    incomplete: false,
    directory,
    id: manifest.id,
    pid: manifest.pid,
    startedAt: manifest.startedAt,
    entries,
  };
}

export async function discardTransaction(root) {
  await fs.rm(journalPath(root), { recursive: true, force: true });
}
