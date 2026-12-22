import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import ts from "typescript";

const DIRECTORY = ".cleanser-cache";
const MAX_BYTES = 8 * 1024 * 1024;
const sourceDirectory = new URL("./", import.meta.url);

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

// The entire selected project participates because findings can depend on other files.
export async function analysisCacheKey(root, config, inputs, sourceByPath) {
  const digest = createHash("sha256");
  const add = (value) => {
    const bytes = Buffer.from(value);
    digest.update(String(bytes.length) + ":");
    digest.update(bytes);
  };
  add(
    JSON.stringify([
      root,
      process.version,
      ts.version,
      new Date().toISOString().slice(0, 10),
      config,
    ]),
  );
  add(await fs.readFile(new URL("../package-lock.json", import.meta.url)));
  for (const name of (await fs.readdir(sourceDirectory))
    .filter((name) => name.endsWith(".js"))
    .sort()) {
    add(name);
    add(await fs.readFile(new URL(name, sourceDirectory)));
  }
  for (const file of inputs) {
    add(path.relative(root, file).split(path.sep).join("/"));
    add(sourceByPath.get(path.normalize(file)) ?? (await fs.readFile(file)));
  }
  return digest.digest("hex");
}

async function cacheDirectory(root, create = false) {
  const directory = path.join(root, DIRECTORY);
  if (create)
    await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Unsafe Cleanser cache directory.");
  return directory;
}

async function readCache(root, key, name) {
  try {
    const directory = await cacheDirectory(root);
    const file = path.join(directory, name);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES)
      return undefined;
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    if (
      data.version !== 1 ||
      data.key !== key ||
      !Array.isArray(data.findings) ||
      data.checksum !== hash(JSON.stringify(data.findings))
    )
      return undefined;
    return data.findings;
  } catch {
    return undefined;
  }
}

async function writeCache(root, key, findings, name) {
  let temporary;
  try {
    const data = JSON.stringify({
      version: 1,
      key,
      findings,
      checksum: hash(JSON.stringify(findings)),
    });
    if (Buffer.byteLength(data) > MAX_BYTES) return;
    const directory = await cacheDirectory(root, true);
    temporary = path.join(directory, randomUUID() + ".tmp");
    await fs.writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, path.join(directory, name));
  } catch {
    // Cache failures must never prevent analysis.
  } finally {
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

export const readAnalysisCache = (root, key) =>
  readCache(root, key, "analysis.json");
export const writeAnalysisCache = (root, key, findings) =>
  writeCache(root, key, findings, "analysis.json");
const referenceVersion = async () =>
  hash(
    "graph-reference-v1:" +
      ts.version +
      ":" +
      (await fs.readFile(
        new URL("./dependency-graph.js", import.meta.url),
        "utf8",
      )),
  );
export const readReferenceCache = async (root) =>
  readCache(root, await referenceVersion(), "references.json");
export const writeReferenceCache = async (root, entries) =>
  writeCache(root, await referenceVersion(), entries, "references.json");
