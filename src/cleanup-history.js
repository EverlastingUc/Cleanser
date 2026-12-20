import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const HISTORY_DIRECTORY = ".cleanser-history";
const HISTORY_FORMAT = "cleanser-cleanup-history";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HASH_PATTERN = /^[0-9a-f]{64}$/u;
const RESERVED_SEGMENTS = new Set([
  ".git",
  "node_modules",
  ".cleanser-backups",
  ".cleanser-journal",
  HISTORY_DIRECTORY,
]);

function hashContent(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeProjectPath(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("A project-relative file path is required.");
  }
  const normalized = value.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//u.test(normalized) ||
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        RESERVED_SEGMENTS.has(segment),
    )
  ) {
    throw new Error("Cleanup history paths must stay inside the project.");
  }
  return segments.join("/");
}

async function assertDirectory(directory, label) {
  const stats = await fs.lstat(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(label + " must be a regular, non-symlink directory.");
  }
}

async function ensureDirectories(base, relativeDirectory) {
  let current = base;
  for (const segment of relativeDirectory.split(/[\\/]/u).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      await fs.mkdir(current, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    await assertDirectory(current, "Cleanup history directory");
  }
  return current;
}

async function writeExclusiveFile(filePath, content) {
  const handle = await fs.open(filePath, "wx", 0o600);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function normalizeSnapshotPath(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.startsWith("/") ||
    /^[A-Za-z]:\//u.test(value) ||
    value
      .split("/")
      .some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error("Cleanup history snapshot path is invalid.");
  }
  return value;
}

async function assertExistingDirectories(base, relativeDirectory, label) {
  let current = base;
  for (const segment of relativeDirectory.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stats = await fs.lstat(current).catch((error) => {
      if (error.code === "ENOENT")
        throw new Error(label + " directory is missing: " + current);
      throw error;
    });
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(
        label + " path contains a symlink or non-directory entry.",
      );
    }
  }
}

async function readSafeFile(base, relativeFile, label) {
  const normalized = normalizeSnapshotPath(relativeFile);
  const parent = path.posix.dirname(normalized);
  if (parent !== ".")
    await assertExistingDirectories(
      base,
      parent.split("/").join(path.sep),
      label,
    );
  const absolute = path.join(base, ...normalized.split("/"));
  const stats = await fs.lstat(absolute).catch((error) => {
    if (error.code === "ENOENT")
      throw new Error(label + " is missing: " + normalized);
    throw error;
  });
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(label + " must be a regular, non-symlink file.");
  }
  return fs.readFile(absolute, "utf8");
}

function validateRunId(runId) {
  if (typeof runId !== "string" || !UUID_PATTERN.test(runId)) {
    throw new Error("A valid cleanup history run ID is required.");
  }
  return runId.toLowerCase();
}

async function getHistoryRoot(root) {
  const absoluteRoot = path.resolve(root);
  await assertDirectory(absoluteRoot, "Project root");
  const historyRoot = path.join(absoluteRoot, HISTORY_DIRECTORY);
  try {
    await assertDirectory(historyRoot, "Cleanup history root");
  } catch (error) {
    if (error.code === "ENOENT")
      return { absoluteRoot, historyRoot, exists: false };
    throw error;
  }
  return { absoluteRoot, historyRoot, exists: true };
}

async function readRunManifest(historyRoot, runId) {
  const normalizedId = validateRunId(runId);
  const runDirectory = path.join(historyRoot, normalizedId);
  await assertDirectory(runDirectory, "Cleanup history run");
  const manifest = JSON.parse(
    await readSafeFile(
      runDirectory,
      "manifest.json",
      "Cleanup history manifest",
    ),
  );
  if (
    !manifest ||
    manifest.format !== HISTORY_FORMAT ||
    manifest.version !== 1 ||
    manifest.id !== normalizedId ||
    typeof manifest.createdAt !== "string" ||
    !Number.isFinite(Date.parse(manifest.createdAt)) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0
  )
    throw new Error("Cleanup history manifest is invalid: " + normalizedId);
  const seen = new Set();
  let totalBytes = 0;
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== "object")
      throw new Error(
        "Cleanup history manifest contains an invalid file entry.",
      );
    const filePath = normalizeProjectPath(entry.filePath);
    if (seen.has(filePath))
      throw new Error(
        "Cleanup history manifest contains a duplicate file path.",
      );
    seen.add(filePath);
    if (
      entry.originalPath !== "original/" + filePath ||
      entry.formattedPath !== "formatted/" + filePath ||
      !HASH_PATTERN.test(entry.originalSha256) ||
      !HASH_PATTERN.test(entry.formattedSha256) ||
      !Number.isSafeInteger(entry.originalBytes) ||
      entry.originalBytes < 0 ||
      !Number.isSafeInteger(entry.formattedBytes) ||
      entry.formattedBytes < 0
    )
      throw new Error(
        "Cleanup history manifest contains invalid snapshot metadata.",
      );
    totalBytes += entry.originalBytes + entry.formattedBytes;
  }
  return {
    id: normalizedId,
    createdAt: manifest.createdAt,
    fileCount: manifest.files.length,
    bytes: totalBytes,
    files: manifest.files,
    runDirectory,
  };
}

export async function createCleanupHistoryRun({ root, files } = {}) {
  if (!Array.isArray(files) || files.length === 0)
    throw new TypeError("A non-empty list of cleaned files is required.");
  const absoluteRoot = path.resolve(root ?? process.cwd());
  await assertDirectory(absoluteRoot, "Project root");
  await ensureDirectories(absoluteRoot, HISTORY_DIRECTORY);
  const historyRoot = path.join(absoluteRoot, HISTORY_DIRECTORY);
  const id = randomUUID();
  const runDirectory = path.join(historyRoot, id);
  await fs.mkdir(runDirectory, { mode: 0o700 });
  const createdAt = new Date().toISOString();
  const manifestFiles = [];
  const seen = new Set();
  try {
    for (const item of files) {
      if (
        !item ||
        typeof item.filePath !== "string" ||
        typeof item.original !== "string" ||
        typeof item.formatted !== "string"
      ) {
        throw new TypeError(
          "Cleanup history requires original and formatted file text.",
        );
      }
      const absoluteFile = path.resolve(item.filePath);
      const relative = path.relative(absoluteRoot, absoluteFile);
      if (
        relative === ".." ||
        relative.startsWith(".." + path.sep) ||
        path.isAbsolute(relative)
      ) {
        throw new Error(
          "Cleanup history file path must stay inside the project.",
        );
      }
      const filePath = normalizeProjectPath(relative.split(path.sep).join("/"));
      if (seen.has(filePath))
        throw new Error("Cleanup history cannot record a file more than once.");
      seen.add(filePath);
      const originalPath = "original/" + filePath;
      const formattedPath = "formatted/" + filePath;
      for (const [snapshotPath, content] of [
        [originalPath, item.original],
        [formattedPath, item.formatted],
      ]) {
        const parent = path.posix.dirname(snapshotPath);
        if (parent !== ".")
          await ensureDirectories(
            runDirectory,
            parent.split("/").join(path.sep),
          );
        await writeExclusiveFile(
          path.join(runDirectory, ...snapshotPath.split("/")),
          content,
        );
      }
      manifestFiles.push({
        filePath,
        originalPath,
        formattedPath,
        originalSha256: hashContent(item.original),
        formattedSha256: hashContent(item.formatted),
        originalBytes: Buffer.byteLength(item.original, "utf8"),
        formattedBytes: Buffer.byteLength(item.formatted, "utf8"),
      });
    }
    const manifest = {
      format: HISTORY_FORMAT,
      version: 1,
      id,
      createdAt,
      files: manifestFiles,
    };
    await writeExclusiveFile(
      path.join(runDirectory, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    return {
      id,
      createdAt,
      fileCount: manifestFiles.length,
      bytes: manifestFiles.reduce(
        (total, file) => total + file.originalBytes + file.formattedBytes,
        0,
      ),
    };
  } catch (error) {
    await fs.rm(runDirectory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function listCleanupHistory({ root = process.cwd() } = {}) {
  const { historyRoot, exists } = await getHistoryRoot(root);
  if (!exists) return [];
  const entries = await fs.readdir(historyRoot, { withFileTypes: true });
  const runs = [];
  for (const entry of entries) {
    if (
      !UUID_PATTERN.test(entry.name) ||
      entry.isSymbolicLink() ||
      !entry.isDirectory()
    )
      continue;
    const run = await readRunManifest(historyRoot, entry.name);
    runs.push({
      id: run.id,
      createdAt: run.createdAt,
      fileCount: run.fileCount,
      bytes: run.bytes,
      files: run.files.map((file) => file.filePath),
    });
  }
  runs.sort(
    (left, right) =>
      right.createdAt.localeCompare(left.createdAt) ||
      right.id.localeCompare(left.id),
  );
  return runs;
}

export async function readCleanupHistorySnapshot({
  root = process.cwd(),
  runId,
  filePath,
  version = "original",
} = {}) {
  if (version !== "original" && version !== "formatted")
    throw new Error('Snapshot version must be "original" or "formatted".');
  const normalizedFile = normalizeProjectPath(filePath);
  const { historyRoot, exists } = await getHistoryRoot(root);
  if (!exists) throw new Error("No Cleanser cleanup history is available.");
  const run = await readRunManifest(historyRoot, runId);
  const entry = run.files.find((file) => file.filePath === normalizedFile);
  if (!entry)
    throw new Error(
      "The selected cleanup run does not contain " + normalizedFile + ".",
    );
  const snapshotPath =
    version === "original" ? entry.originalPath : entry.formattedPath;
  const content = await readSafeFile(
    run.runDirectory,
    snapshotPath,
    "Cleanup snapshot",
  );
  const expectedHash =
    version === "original" ? entry.originalSha256 : entry.formattedSha256;
  const expectedBytes =
    version === "original" ? entry.originalBytes : entry.formattedBytes;
  if (
    hashContent(content) !== expectedHash ||
    Buffer.byteLength(content, "utf8") !== expectedBytes
  ) {
    throw new Error(
      "Cleanup history snapshot checksum mismatch: " + normalizedFile,
    );
  }
  return content;
}
