import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeProject } from "./analyzer.js";
import { matchesPattern, withProjectWriteLock } from "./cleaner.js";
import { formattedDigests } from "./snapshots.js";

const maxBytes = 16_000_000;
const fingerprint = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function collect(root, config) {
  const sources = new Map();
  const files = await formattedDigests(root, config, sources);
  const diagnostics = Object.create(null);
  for (const {
    filePath,
    ruleId,
    severity,
    line,
    column,
    message,
  } of await analyzeProject({ root, config, sourceOverrides: sources })) {
    if (!Object.hasOwn(files, filePath))
      throw new Error("Project changed while collecting regression evidence");
    (diagnostics[filePath] ??= []).push([
      ruleId,
      severity,
      line,
      column,
      fingerprint(message),
    ]);
  }
  for (const file of Object.keys(files)) {
    files[file] = {
      formatted: files[file],
      diagnostics: diagnostics[file] ?? [],
    };
  }
  return files;
}

// Publish exclusively. A file created by another process during collection wins.
async function createBaseline(target, files) {
  const body =
    JSON.stringify({ version: 1, files, digest: fingerprint(files) }, null, 2) +
    "\n";
  if (Buffer.byteLength(body) > maxBytes)
    throw new Error("Regression baseline exceeds 16 MB");
  const temp = target + ".cleanser-tmp-" + randomUUID();
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(body);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.link(temp, target);
  } finally {
    await fs.unlink(temp);
  }
}

async function readBaseline(target) {
  const stats = await fs.lstat(target).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stats) return;
  if (!stats.isFile() || stats.size > maxBytes)
    throw new Error("Expected a regular regression baseline within 16 MB");
  const { version, files, digest } = JSON.parse(
    await fs.readFile(target, "utf8"),
  );
  if (
    version !== 1 ||
    !files ||
    typeof files !== "object" ||
    Array.isArray(files) ||
    digest !== fingerprint(files)
  )
    throw new Error("Invalid regression baseline or integrity mismatch");
  for (const [file, entry] of Object.entries(files)) {
    if (
      !file ||
      file.includes("\\") ||
      file.split("/").some((s) => ["", ".", ".."].includes(s)) ||
      /[\x00-\x1f]/.test(file) ||
      !/^sha256:[a-f0-9]{64}$/.test(entry?.formatted) ||
      !Array.isArray(entry.diagnostics) ||
      entry.diagnostics.some(
        (d) =>
          !Array.isArray(d) ||
          d.length !== 5 ||
          typeof d[0] !== "string" ||
          typeof d[1] !== "string" ||
          !Number.isInteger(d[2]) ||
          !Number.isInteger(d[3]) ||
          !/^[a-f0-9]{64}$/.test(d[4]),
      )
    )
      throw new Error("Invalid regression baseline entry");
  }
  return files;
}

export async function runRegression({
  root = process.cwd(),
  config,
  baseline = "default",
  create = false,
} = {}) {
  if (
    typeof baseline !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(baseline) ||
    typeof create !== "boolean"
  )
    throw new Error("Invalid regression baseline name or operation");
  root = path.resolve(root);
  const fileName = `.cleanser-regression.${baseline}.json`;
  if (
    config.safety?.protected_paths?.some((pattern) =>
      matchesPattern(fileName, pattern),
    )
  )
    throw new Error("Regression baseline is protected");
  const target = path.join(root, fileName);
  const operation = async () => {
    const expected = await readBaseline(target);
    const differences = [];
    if (!expected && !create)
      return { baseline, status: "missing", files: 0, differences };
    if (expected && create)
      throw new Error("Baseline already exists. Choose a new name.");
    const actual = await collect(root, config);
    const files = Object.keys(actual).length;
    if (create) {
      await createBaseline(target, actual);
      return { baseline, status: "created", files, differences };
    }
    for (const filePath of [
      ...new Set([...Object.keys(actual), ...Object.keys(expected)]),
    ].sort()) {
      if (!Object.hasOwn(actual, filePath))
        differences.push({ filePath, status: "removed" });
      else if (!Object.hasOwn(expected, filePath))
        differences.push({ filePath, status: "added" });
      else {
        if (actual[filePath].formatted !== expected[filePath].formatted)
          differences.push({ filePath, status: "format" });
        if (
          fingerprint(actual[filePath].diagnostics) !==
          fingerprint(expected[filePath].diagnostics)
        )
          differences.push({ filePath, status: "diagnostics" });
      }
    }
    return {
      baseline,
      status: differences.length ? "mismatch" : "matched",
      files,
      differences,
    };
  };
  return create ? withProjectWriteLock(root, operation) : operation();
}
