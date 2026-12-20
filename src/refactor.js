import { beginTransaction } from "./transaction-journal.js";
import { allowsRuleFix } from "./approval-policy.js";
import { loadConfig } from "./config.js";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { decodeUtf8, readCachedText } from "./file-cache.js";
import path from "node:path";
import {
  analyzeProject,
  applySafeFixPlan,
  createSafeFixPlan,
} from "./analyzer.js";
import {
  collectProjectFiles,
  createBackup,
  createUnifiedDiff,
  isIncludedPath,
  isSafeProjectFile,
  writeAtomically,
  withProjectWriteLock,
} from "./cleaner.js";

const ANALYZABLE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizeRelativePath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("A non-empty project-relative file path is required.");
  }
  const normalized = filePath.replace(/\\/g, "/");
  if (
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((segment) => segment === ".." || segment === "")
  ) {
    throw new Error(`Refactoring path is not project-relative: "${filePath}".`);
  }
  return normalized;
}

function resolveProjectPath(root, relativePath) {
  const absolutePath = path.resolve(root, ...relativePath.split("/"));
  const relative = path.relative(root, absolutePath);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `Refactoring path escapes the project root: "${relativePath}".`,
    );
  }
  return absolutePath;
}

function projectPlanDigest(plan) {
  return sha256(
    JSON.stringify({
      version: plan.version,
      root: plan.root,
      files: plan.files.map((file) => [
        file.filePath,
        file.sourceHash,
        file.sourceLength,
        file.updatedHash,
        file.fixCount,
        file.plan.planHash,
      ]),
    }),
  );
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new Error("Cleanser refactoring operation was cancelled.");
  }
}

function validateSignal(signal) {
  if (
    signal !== undefined &&
    (!signal ||
      typeof signal !== "object" ||
      typeof signal.aborted !== "boolean" ||
      typeof signal.addEventListener !== "function")
  ) {
    throw new TypeError('"signal" must be an AbortSignal when provided.');
  }
}

/**
 * Analyze the project and build a read-only, multi-file refactoring preview.
 * Analysis and edit offsets are tied to the same captured source snapshots.
 */
export async function previewProjectSafeFixes({
  root = process.cwd(),
  config,
  changedFiles,
  analyze = analyzeProject,
  signal,
} = {}) {
  if (!config || typeof config !== "object") {
    throw new TypeError("A Cleanser configuration object is required.");
  }
  if (typeof analyze !== "function") {
    throw new TypeError('"analyze" must be a function.');
  }
  validateSignal(signal);
  if (
    changedFiles !== undefined &&
    (!Array.isArray(changedFiles) ||
      changedFiles.some(
        (filePath) => typeof filePath !== "string" || filePath.length === 0,
      ))
  ) {
    throw new TypeError(
      '"changedFiles" must be an array of project-relative paths.',
    );
  }

  const absoluteRoot = path.resolve(root);
  const changedPathSet =
    changedFiles === undefined
      ? undefined
      : new Set(
          changedFiles.map((filePath) => normalizeRelativePath(filePath)),
        );
  const candidates = await collectProjectFiles(absoluteRoot, config);
  const sourceByRelativePath = new Map();
  const sourceOverrides = new Map();

  for (const candidate of candidates) {
    throwIfAborted(signal);
    if (!ANALYZABLE_EXTENSIONS.has(path.extname(candidate).toLowerCase())) {
      continue;
    }
    const relativePath = path
      .relative(absoluteRoot, candidate)
      .split(path.sep)
      .join("/");
    if (changedPathSet && !changedPathSet.has(relativePath)) continue;
    if (!(await isSafeProjectFile(absoluteRoot, candidate))) continue;

    const source = await readCachedText(candidate);
    sourceByRelativePath.set(relativePath, source);
    sourceOverrides.set(path.normalize(path.resolve(candidate)), source);
  }

  const findings = await analyze({
    root: absoluteRoot,
    config,
    changedFiles,
    sourceOverrides,
  });
  const findingsByFile = new Map();
  for (const finding of findings) {
    if (!finding || typeof finding.filePath !== "string") continue;
    const relativePath = normalizeRelativePath(finding.filePath);
    if (!sourceByRelativePath.has(relativePath)) continue;
    const entries = findingsByFile.get(relativePath) ?? [];
    entries.push(finding);
    findingsByFile.set(relativePath, entries);
  }

  const files = [];
  for (const [relativePath, fileFindings] of findingsByFile) {
    throwIfAborted(signal);
    const source = sourceByRelativePath.get(relativePath);
    const absolutePath = resolveProjectPath(absoluteRoot, relativePath);
    const plan = createSafeFixPlan(source, absolutePath, fileFindings, config);
    const updatedSource =
      plan.fixes.length > 0 ? applySafeFixPlan(source, plan) : source;
    files.push({
      filePath: relativePath,
      sourceHash: plan.sourceHash,
      sourceLength: source.length,
      updatedHash: sha256(updatedSource),
      fixCount: plan.fixes.length,
      diff: createUnifiedDiff(relativePath, source, updatedSource),
      plan,
    });
  }
  files.sort((left, right) =>
    left.filePath < right.filePath
      ? -1
      : left.filePath > right.filePath
        ? 1
        : 0,
  );

  const result = {
    version: 1,
    root: absoluteRoot,
    files,
    summary: {
      analyzedFiles: sourceByRelativePath.size,
      filesWithFindings: findingsByFile.size,
      filesWithFixes: files.filter((file) => file.fixCount > 0).length,
      fixCount: files.reduce((sum, file) => sum + file.fixCount, 0),
      conflictCount: files.reduce(
        (sum, file) => sum + file.plan.conflicts.length,
        0,
      ),
      manualReviewCount: files.reduce(
        (sum, file) =>
          sum +
          file.plan.assessments.filter((assessment) => !assessment.fixable)
            .length,
        0,
      ),
    },
  };
  result.planHash = projectPlanDigest(result);
  return result;
}

/**
 * Apply a previously previewed project plan as one guarded transaction.
 * Explicit confirmation is mandatory; all source snapshots are checked before
 * the first backup or write. A failed write triggers reverse-order rollback.
 */
export async function applyProjectSafeFixes({
  root = process.cwd(),
  config,
  plan,
  confirmed = false,
  signal,
  operations = {},
} = {}) {
  if (!config || typeof config !== "object") {
    throw new TypeError("A Cleanser configuration object is required.");
  }
  validateSignal(signal);
  if (confirmed !== true) {
    throw new Error(
      "Project refactoring is preview-only until confirmed is explicitly true.",
    );
  }
  const absoluteRoot = path.resolve(root);
  if (
    !plan ||
    plan.version !== 1 ||
    plan.root !== absoluteRoot ||
    !Array.isArray(plan.files) ||
    typeof plan.planHash !== "string" ||
    projectPlanDigest(plan) !== plan.planHash
  ) {
    throw new Error(
      "Project refactoring plan is invalid or has been modified.",
    );
  }

  const io = {
    readFile: async (filePath) => decodeUtf8(await fs.readFile(filePath)),
    stat: (filePath) => fs.stat(filePath),
    isSafeProjectFile,
    createBackup,
    writeAtomically,
    withProjectWriteLock,
    ...operations,
  };
  for (const [name, fn] of Object.entries(io)) {
    if (typeof fn !== "function") {
      throw new TypeError(
        `Refactoring operation "${name}" must be a function.`,
      );
    }
  }

  return io.withProjectWriteLock(absoluteRoot, async () => {
    throwIfAborted(signal);
    async function recheckPolicy(file) {
      const latest = config._root ? await loadConfig(absoluteRoot) : config;
      if (
        !latest.enabled ||
        !isIncludedPath(file.filePath, latest) ||
        file.plan.fixes.some((fix) => !allowsRuleFix(latest, fix.ruleId))
      )
        throw new Error(
          "Refactoring blocked by current configuration or rule approval policy: " +
            file.filePath,
        );
    }
    const prepared = [];

    for (const file of plan.files) {
      if (file.fixCount === 0) continue;
      throwIfAborted(signal);
      const relativePath = normalizeRelativePath(file.filePath);
      const absolutePath = resolveProjectPath(absoluteRoot, relativePath);
      if (!isIncludedPath(relativePath, config)) {
        throw new Error(
          `Refactoring target is no longer included by configuration: "${relativePath}". No files were changed.`,
        );
      }
      if (!(await io.isSafeProjectFile(absoluteRoot, absolutePath))) {
        throw new Error(
          `Refactoring target is no longer a safe regular project file: "${relativePath}". No files were changed.`,
        );
      }

      const original = await io.readFile(absolutePath);
      if (
        original.length !== file.sourceLength ||
        sha256(original) !== file.sourceHash
      ) {
        throw new Error(
          `Refactoring plan is stale for "${relativePath}". Re-run preview; no files were changed.`,
        );
      }
      await recheckPolicy(file);
      const updated = applySafeFixPlan(original, file.plan);
      if (sha256(updated) !== file.updatedHash) {
        throw new Error(
          `Refactoring output integrity check failed for "${relativePath}". No files were changed.`,
        );
      }
      const stats = await io.stat(absolutePath);
      prepared.push({
        filePath: absolutePath,
        relativePath,
        original,
        updated,
        mode: stats.mode,
      });
    }

    if (prepared.length === 0) {
      return { appliedFiles: [], fixCount: 0, rolledBackFiles: [] };
    }

    throwIfAborted(signal);
    for (const item of prepared) {
      throwIfAborted(signal);
      await io.createBackup(absoluteRoot, item.filePath, item.original);
    }

    const transaction = await beginTransaction({
      root: absoluteRoot,
      items: prepared.map(({ filePath, original, updated, mode }) => ({
        filePath,
        original,
        formatted: updated,
        mode,
      })),
    });
    const written = [];
    try {
      for (const item of prepared) {
        throwIfAborted(signal);
        if (!(await io.isSafeProjectFile(absoluteRoot, item.filePath))) {
          throw new Error(
            `Refactoring target became unsafe before write: "${item.relativePath}".`,
          );
        }
        const current = await io.readFile(item.filePath);
        if (current !== item.original) {
          throw new Error(
            `File changed after preview: "${item.relativePath}". The newer content was preserved.`,
          );
        }
        await recheckPolicy(
          plan.files.find((f) => f.filePath === item.relativePath),
        );
        const replaced = await io.writeAtomically(
          item.filePath,
          item.updated,
          item.mode,
          async () => {
            if (
              !(await io.isSafeProjectFile(absoluteRoot, item.filePath)) ||
              (await io.readFile(item.filePath)) !== item.original
            )
              throw new Error("Source changed before replacement.");
            await recheckPolicy(
              plan.files.find((f) => f.filePath === item.relativePath),
            );
            return true;
          },
        );
        if (replaced === false)
          throw new Error("Refactoring replacement was refused.");
        written.push(item);
      }
    } catch (error) {
      const rollbackErrors = [];
      for (const item of written.reverse()) {
        try {
          if (!(await io.isSafeProjectFile(absoluteRoot, item.filePath))) {
            throw new Error("File is no longer a safe regular project file.");
          }
          const current = await io.readFile(item.filePath);
          if (current !== item.updated) {
            throw new Error("File changed after Cleanser wrote it.");
          }
          const restored = await io.writeAtomically(
            item.filePath,
            item.original,
            item.mode,
            async () =>
              (await io.isSafeProjectFile(absoluteRoot, item.filePath)) &&
              (await io.readFile(item.filePath)) === item.updated,
          );
          if (restored === false)
            throw new Error("Rollback replacement was refused.");
        } catch (rollbackError) {
          rollbackErrors.push(`${item.relativePath}: ${rollbackError.message}`);
        }
      }
      if (rollbackErrors.length === 0)
        await transaction.commit().catch(() => {});
      const rollbackSummary =
        rollbackErrors.length > 0
          ? ` Rollback could not restore: ${rollbackErrors.join("; ")}. Original backups remain in .cleanser-backups; run \`cleanser recover\` to inspect the transaction journal.`
          : written.length > 0
            ? " Previously written files were restored to their original contents."
            : " No files had been changed.";
      throw new Error(
        `Project refactoring failed: ${error.message}.${rollbackSummary}`,
        { cause: error },
      );
    }

    await transaction.commit();

    return {
      appliedFiles: prepared.map((item) => item.relativePath),
      fixCount: prepared.reduce(
        (sum, item) =>
          sum +
          plan.files.find((file) => file.filePath === item.relativePath)
            .fixCount,
        0,
      ),
      rolledBackFiles: [],
    };
  });
}
