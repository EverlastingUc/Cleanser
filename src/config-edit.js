import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import {
  getConfigFile,
  loadConfig,
  validateConfig,
  CONFIG_JSON_FILE,
} from "./config.js";
import {
  isSafeProjectFile,
  withProjectWriteLock,
  writeAtomically,
} from "./cleaner.js";
import { listRules } from "./analyzer.js";

const scalarKeys = new Set([
  "enabled",
  "mode",
  "trigger",
  "files.include",
  "files.exclude",
  "formatting.indentation",
  "formatting.quote_style",
  "formatting.semicolons",
  "formatting.normalize_line_endings",
  "analysis.preset",
  "safety.protected_paths",
  "safety.require_clean_working_tree",
  "safety.maximum_changed_files",
  "safety.maximum_change_bytes",
]);
const jsonKeys = new Set([
  "enabled",
  "files.include",
  "files.exclude",
  "safety.protected_paths",
  "safety.require_clean_working_tree",
  "safety.maximum_changed_files",
  "safety.maximum_change_bytes",
]);
const rules = new Map(listRules().map((rule) => [rule.id, rule]));
const ruleIds = new Set(rules.keys());

function allowedPath(key) {
  if (scalarKeys.has(key)) return key.split(".");
  const parts = key.split(".");
  if (
    parts.length === 3 &&
    parts[0] === "analysis" &&
    parts[1] === "rules" &&
    ruleIds.has(parts[2])
  )
    return parts;
  throw new Error(
    "Unsupported configuration key. Use a supported project setting or analysis.rules.<rule-id>.",
  );
}

export async function getConfigValue(root, key) {
  const parts = allowedPath(key);
  const config = await loadConfig(root, { allowDisabled: true });
  const value = parts.reduce((value, part) => value?.[part], config);
  if (value === undefined && parts[1] === "rules") {
    return parts[2] === "near-duplicate-code"
      ? "off"
      : rules.get(parts[2]).severity;
  }
  return value;
}

export async function setConfigValue(root, key, input) {
  root = path.resolve(root);
  const parts = allowedPath(key);
  if (typeof input !== "string")
    throw new Error("Configuration value must be a string.");
  let value =
    key === "formatting.indentation" && /^\d+$/.test(input)
      ? Number(input)
      : input;
  if (jsonKeys.has(key)) {
    try {
      value = JSON.parse(input);
    } catch {
      throw new Error("This configuration value must be valid JSON.");
    }
  }
  return withProjectWriteLock(root, async () => {
    const config = await loadConfig(root, { allowDisabled: true });
    const baseline = JSON.stringify(config);
    const candidate = structuredClone(config);
    let target = candidate;
    for (const part of parts.slice(0, -1)) target = target[part];
    target[parts.at(-1)] = value;
    validateConfig(candidate);

    const name = await getConfigFile(root);
    const file = path.join(root, name);
    if (!(await isSafeProjectFile(root, file)))
      throw new Error("Unsafe configuration file.");
    const original = await fs.readFile(file, "utf8");
    const mode = (await fs.stat(file)).mode;
    const doc = YAML.parseDocument(original, { uniqueKeys: true });
    if (doc.errors.length) throw doc.errors[0];
    doc.setIn(["cleanser", ...parts], value);
    const updated =
      name === CONFIG_JSON_FILE
        ? JSON.stringify(doc.toJS(), null, 2) + "\n"
        : doc.toString();
    const replaced = await writeAtomically(file, updated, mode, async () => {
      if (
        !(await isSafeProjectFile(root, file)) ||
        (await getConfigFile(root)) !== name ||
        (await fs.readFile(file, "utf8")) !== original ||
        JSON.stringify(await loadConfig(root, { allowDisabled: true })) !==
          baseline
      )
        throw new Error(
          "Configuration changed during update. Retry the command.",
        );
      return true;
    });
    if (!replaced) throw new Error("Configuration update was refused.");
    return { key, value, file: name };
  });
}
