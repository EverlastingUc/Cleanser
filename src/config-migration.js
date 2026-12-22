import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import {
  withProjectWriteLock,
  writeAtomically,
  isSafeProjectFile,
} from "./cleaner.js";
import {
  CONFIG_FILE,
  CONFIG_JSON_FILE,
  getConfigFile,
  loadConfig,
} from "./config.js";

async function migrateConfigFormatOperation({ root = process.cwd(), to } = {}) {
  if (to !== "clns" && to !== "json") {
    throw new Error('Target format must be "clns" or "json".');
  }
  const absoluteRoot = path.resolve(root);
  const targetName = to === "json" ? CONFIG_JSON_FILE : CONFIG_FILE;
  const targetPath = path.join(absoluteRoot, targetName);
  try {
    await fs.lstat(targetPath);
    throw new Error(
      `${targetName} already exists; Cleanser left it unchanged.`,
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await loadConfig(absoluteRoot, { allowDisabled: true });
  const sourceName = await getConfigFile(absoluteRoot);
  if (sourceName === targetName) {
    throw new Error(`Configuration is already in ${to} format.`);
  }

  const sourcePath = path.join(absoluteRoot, sourceName);
  const sourceStats = await fs.stat(sourcePath);
  const sourceText = await fs.readFile(sourcePath, "utf8");
  let rawConfig;
  try {
    rawConfig = YAML.parse(sourceText, { uniqueKeys: true });
  } catch (error) {
    throw new Error(`Could not parse ${sourceName}: ${error.message}`, {
      cause: error,
    });
  }
  const targetText =
    to === "json"
      ? `${JSON.stringify(rawConfig, null, 2)}\n`
      : YAML.stringify(rawConfig);
  let handle;
  let targetCreated = false;
  try {
    handle = await fs.open(targetPath, "wx", sourceStats.mode & 0o777);
    targetCreated = true;
    await handle.writeFile(targetText, "utf8");
    await handle.sync();
    await handle.close();
  } catch (error) {
    await handle?.close().catch(() => {});
    if (targetCreated) {
      await fs.rm(targetPath, { force: true }).catch(() => {});
    }
    if (error.code === "EEXIST") {
      throw new Error(
        targetName + " already exists; Cleanser left it unchanged.",
      );
    }
    throw error;
  }

  const backupPath = path.join(
    absoluteRoot,
    `.cleanser-migration-${randomUUID()}.bak`,
  );
  let sourceMoved = false;
  try {
    if (
      !(await isSafeProjectFile(absoluteRoot, sourcePath)) ||
      (await fs.readFile(sourcePath, "utf8")) !== sourceText
    )
      throw new Error("Configuration changed during migration.");
    await fs.rename(sourcePath, backupPath);
    sourceMoved = true;
    if ((await fs.readFile(backupPath, "utf8")) !== sourceText)
      throw new Error("Configuration changed during migration.");
    await loadConfig(absoluteRoot, { allowDisabled: true });
    await fs.rm(backupPath);
  } catch (error) {
    await fs.rm(targetPath, { force: true }).catch(() => {});
    if (sourceMoved) {
      try {
        await fs.rename(backupPath, sourcePath);
      } catch (restoreError) {
        throw new Error(
          `Configuration migration failed and rollback could not restore ${sourceName}; original data remains at ${path.basename(backupPath)}.`,
          { cause: restoreError },
        );
      }
    }
    throw error;
  }

  return { from: sourceName, to: targetName };
}

export async function migrateConfigFormat(options = {}) {
  const { root = process.cwd() } = options;
  return withProjectWriteLock(root, () =>
    migrateConfigFormatOperation(options),
  );
}

// Legacy (v0/unversioned) documents use the same nested settings; migration
// explicitly stamps the current schema and validates all settings before writing.
export async function migrateConfigVersion({
  root = process.cwd(),
  to = 1,
} = {}) {
  if (to !== 1)
    throw new Error(
      "Only migration to configuration schema version 1 is supported.",
    );
  root = path.resolve(root);
  return withProjectWriteLock(root, async () => {
    const name = await getConfigFile(root);
    const file = path.join(root, name);
    if (!(await isSafeProjectFile(root, file)))
      throw new Error("Unsafe configuration file.");
    const stats = await fs.stat(file);
    if (stats.size > 1024 * 1024)
      throw new Error("Configuration exceeds 1 MiB.");
    const original = await fs.readFile(file, "utf8");
    const doc = YAML.parseDocument(original, { uniqueKeys: true });
    if (name === CONFIG_JSON_FILE) JSON.parse(original);
    if (doc.errors.length) throw doc.errors[0];
    const value = doc.toJS();
    if (
      !value?.cleanser ||
      typeof value.cleanser !== "object" ||
      Array.isArray(value.cleanser)
    )
      throw new Error("Expected a cleanser configuration object.");
    const from =
      value.cleanser.version === undefined ? 0 : value.cleanser.version;
    if (from === to) {
      await loadConfig(root, { allowDisabled: true });
      return { file: name, from, to, changed: false };
    }
    if (from !== 0)
      throw new Error("Unsupported source schema version: " + from);
    doc.setIn(["cleanser", "version"], to);
    const updated =
      name === CONFIG_JSON_FILE
        ? JSON.stringify(doc.toJS(), null, 2) + "\n"
        : doc.toString();
    await loadConfig(root, { allowDisabled: true, source: updated });
    const replaced = await writeAtomically(
      file,
      updated,
      stats.mode,
      async () => {
        if (
          !(await isSafeProjectFile(root, file)) ||
          (await getConfigFile(root)) !== name ||
          (await fs.readFile(file, "utf8")) !== original
        )
          throw new Error("Configuration changed during migration.");
        // Inheritance may have changed while the proposed migration was checked.
        await loadConfig(root, { allowDisabled: true, source: updated });
        return true;
      },
    );
    if (!replaced) throw new Error("Configuration migration was refused.");
    return { file: name, from, to, changed: true };
  });
}
