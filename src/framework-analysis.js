import fs from "node:fs/promises";
import path from "node:path";
import { isSafeProjectFile } from "./cleaner.js";
import {
  inspectFrameworkJavaScript,
  inspectFrameworkComponent,
} from "./framework-js.js";
import { inspectFrameworkNative } from "./framework-native.js";
import { inspectFrameworkConfig } from "./framework-config.js";

const MAX_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 1500;
const MAX_FINDINGS = 100;
const MAX_EVIDENCE = 100;
const MAX_PROJECTS = 256;
const ignored =
  /(?:^|\/)(?:node_modules|\.git|vendor|\.venv|venv|\.gradle|\.cleanser-backups|\.cleanser-history|\.cleanser-journal|dist|build|target|coverage|\.next|\.nuxt|obj|__pycache__)(?:\/|$)/;
const js = /\.[cm]?[jt]sx?$/i;
const pythonMarker =
  /^(?:requirements(?:[-.][^/]*)?\.txt|pyproject\.toml|Pipfile)$/i;

function marker(id, file) {
  const base = path.posix.basename(file);
  if (id <= 230) return base === "package.json";
  if (id <= 232) return pythonMarker.test(base);
  if (id === 233) return base === "composer.json";
  if (id === 234)
    return ["pom.xml", "build.gradle", "build.gradle.kts"].includes(base);
  if (id === 235) return /\.(?:csproj|sln)$/i.test(base);
  if (id === 236) return base === "Cargo.toml";
  if (id === 237) return base === "go.mod";
  return base.toLowerCase() === "cmakelists.txt";
}

function relevant(id, file) {
  const base = path.posix.basename(file);
  switch (id) {
    case 225:
      return /\.vue$/i.test(file);
    case 227:
      return /\.svelte$/i.test(file);
    case 226:
      return js.test(file) || base === "angular.json";
    case 228:
      return js.test(file) || base === "package.json";
    case 223:
    case 224:
    case 229:
    case 230:
      return js.test(file);
    case 231:
    case 232:
      return /\.py$/i.test(file);
    case 233:
      return /\.php$/i.test(file);
    case 234:
      return /\.java$/i.test(file);
    case 235:
      return /\.(?:cs|csproj)$/i.test(file);
    case 236:
      return /\.rs$/i.test(file) || base === "Cargo.toml";
    case 237:
      return /\.go$/i.test(file) || base === "go.mod";
    case 238:
      return base.toLowerCase() === "cmakelists.txt";
    default:
      return false;
  }
}

function position(source, offset, supplied) {
  if (supplied) return { line: supplied.row + 1, column: supplied.column + 1 };
  const lines = source.slice(0, Math.max(0, offset)).split(/\r\n|\r|\n/);
  return { line: lines.length, column: lines.at(-1).length + 1 };
}

function targetPath(from, value) {
  if (
    typeof value !== "string" ||
    !value ||
    /[\\\0:$*?{}<>|;\r\n]/.test(value) ||
    path.posix.isAbsolute(value)
  )
    return undefined;
  const normalized = path.posix.normalize(
    path.posix.join(path.posix.dirname(from), value),
  );
  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    ignored.test(normalized)
  )
    return undefined;
  return normalized.replace(/\/$/, "");
}

function nearest(file, markers) {
  let dir = path.posix.dirname(file);
  while (!markers.has(dir) && dir !== ".") dir = path.posix.dirname(dir);
  return markers.has(dir) ? dir : undefined;
}

export async function analyzeProjectFrameworks({ root, files, frameworks }) {
  const sorted = [...new Set(files)]
    .filter((file) => targetPath("root", file) === file)
    .sort();
  const known = new Set(sorted);
  const dirs = new Set(["."]);
  for (const file of sorted) {
    for (
      let dir = path.posix.dirname(file);
      !dirs.has(dir);
      dir = path.posix.dirname(dir)
    )
      dirs.add(dir);
  }
  const groups = new Map();
  for (const { id, name, filePath } of frameworks) {
    if (!known.has(filePath)) continue;
    const projectRoot = path.posix.dirname(filePath);
    const key = id + "\0" + projectRoot;
    if (!groups.has(key))
      groups.set(key, { id, name, projectRoot, metadataFiles: [] });
    groups.get(key).metadataFiles.push(filePath);
  }
  const findings = [];
  const projects = [];
  const cache = new Map();
  let totalBytes = 0;
  let budgetLimited = false;
  async function read(file) {
    if (cache.has(file)) return cache.get(file);
    if (cache.size >= MAX_FILES) {
      budgetLimited = true;
      return undefined;
    }
    let source;
    try {
      const stats = await fs.lstat(path.join(root, file));
      if (
        stats.isFile() &&
        stats.size <= MAX_BYTES &&
        totalBytes + stats.size <= MAX_TOTAL_BYTES &&
        (await isSafeProjectFile(root, file))
      ) {
        const contents = await fs.readFile(path.join(root, file));
        if (
          contents.length <= MAX_BYTES &&
          totalBytes + contents.length <= MAX_TOTAL_BYTES
        ) {
          totalBytes += contents.length;
          source = new TextDecoder("utf-8", { fatal: true }).decode(contents);
        } else budgetLimited = true;
      } else if (
        stats.size > MAX_BYTES ||
        totalBytes + stats.size > MAX_TOTAL_BYTES
      )
        budgetLimited = true;
    } catch {
      /* Missing, unsafe or unreadable sources are reported as skipped. */
    }
    cache.set(file, source);
    return source;
  }

  for (const group of [...groups.values()].slice(0, MAX_PROJECTS)) {
    const project = {
      ...group,
      confidence: "metadata-only",
      checkedFiles: 0,
      skippedFiles: 0,
      skipped: [],
      evidence: [],
      findingCount: 0,
      truncated: false,
    };
    projects.push(project);
    const markers = new Set(
      sorted
        .filter((file) => marker(group.id, file))
        .map((file) => path.posix.dirname(file)),
    );
    let packageType;
    if (group.id === 228) {
      try {
        packageType = JSON.parse(
          await read(path.posix.join(group.projectRoot, "package.json")),
        ).type;
      } catch {
        /* Invalid or missing manifest. */
      }
    }
    const evidenceKeys = new Set();
    const skipped = new Set();
    const findingKeys = new Set();
    const ctx = {
      id: group.id,
      packageType,
      packageNames: new Map(),
      relative: (file) => path.posix.relative(group.projectRoot, file),
      target(file, value) {
        const target = targetPath(file, value);
        return target === undefined ? undefined : known.has(target);
      },
      directory(file, value) {
        const target = targetPath(file, value);
        return target === undefined ? undefined : dirs.has(target);
      },
      skip(file, reason) {
        if (skipped.has(file)) return;
        skipped.add(file);
        if (project.skipped.length < MAX_EVIDENCE)
          project.skipped.push({ filePath: file, reason });
      },
      evidence(file, source, offset, kind, supplied) {
        const location = position(source, offset, supplied);
        const key =
          file + "\0" + location.line + ":" + location.column + "\0" + kind;
        project.confidence = "corroborated";
        if (evidenceKeys.has(key)) return;
        if (project.evidence.length >= MAX_EVIDENCE) {
          project.truncated = true;
          return;
        }
        evidenceKeys.add(key);
        project.evidence.push({ filePath: file, ...location, kind });
      },
      report(file, source, offset, ruleId, message, confidence, supplied) {
        const location = position(source, offset, supplied);
        const key =
          file + "\0" + location.line + ":" + location.column + "\0" + ruleId;
        if (findingKeys.has(key)) return;
        if (project.findingCount >= MAX_FINDINGS) {
          project.truncated = true;
          return;
        }
        findingKeys.add(key);
        ctx.evidence(file, source, offset, ruleId, supplied);
        project.findingCount++;
        findings.push({
          filePath: file,
          ...location,
          ruleId,
          message,
          severity: "warning",
          confidence,
          frameworkId: group.id,
          projectRoot: group.projectRoot,
          reviewOnly: true,
        });
      },
    };
    for (const file of sorted) {
      if (
        !relevant(group.id, file) ||
        nearest(file, markers) !== group.projectRoot
      )
        continue;
      const source = await read(file);
      if (source === undefined) {
        ctx.skip(
          file,
          "Source unavailable, unsafe, invalid UTF-8 or over analysis budget.",
        );
        continue;
      }
      try {
        await inspectFrameworkConfig(ctx, file, source);
        if (group.id <= 230) {
          inspectFrameworkJavaScript(ctx, file, source);
          await inspectFrameworkComponent(ctx, file, source);
        } else await inspectFrameworkNative(ctx, file, source);
      } catch {
        ctx.skip(file, "Source parser rejected input or is unavailable.");
      }
      if (!skipped.has(file)) project.checkedFiles++;
    }
    project.skippedFiles = skipped.size;
    if (project.skippedFiles > project.skipped.length) project.truncated = true;
  }

  return {
    projects,
    findings,
    projectCount: groups.size,
    inspectedProjectCount: projects.length,
    budgetLimited: budgetLimited || groups.size > MAX_PROJECTS,
  };
}
