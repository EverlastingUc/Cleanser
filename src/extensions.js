import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import {
  definePlugin,
  runPlugin,
  getMissingPluginDependencies,
  validateExtensionVersion,
} from "./plugin-api.js";
import {
  defineLanguageAdapter,
  formatWithLanguageAdapter,
  createLanguageAdapterRegistry,
} from "./language-adapters.js";
import {
  isIncludedPath,
  isSafeProjectFile,
  isProtectedProjectPath,
  collectProjectFiles,
  createUnifiedDiff,
  withProjectWriteLock,
  cleanProject,
  previewProject,
} from "./cleaner.js";
import { listRules } from "./analyzer.js";
import { loadConfig } from "./config.js";

const packs = [
  {
    name: "imports",
    version: "1.0.0",
    description: "Report duplicate, unused and unresolved imports.",
    rules: {
      "unused-import": "warning",
      "duplicate-import": "error",
      "broken-import": "error",
    },
  },
  {
    name: "control-flow",
    version: "1.0.0",
    description: "Review constant branches, empty blocks and unreachable code.",
    rules: {
      "constant-condition": "warning",
      "empty-block": "warning",
      "unreachable-code": "error",
    },
  },
  {
    name: "review",
    version: "1.0.0",
    description: "Keep stylistic suggestions informational.",
    rules: {
      "object-shorthand": "info",
      "import-grouping": "info",
      "import-order": "info",
    },
  },
];
const hash = (value) => createHash("sha256").update(value).digest("hex");
const packName = /^[a-z][a-z0-9-]{0,63}$/;
const packVersion = /^\d+\.\d+\.\d+$/;
function validatedPack(value) {
  if (
    !value ||
    typeof value.name !== "string" ||
    typeof value.version !== "string" ||
    !packName.test(value.name) ||
    !packVersion.test(value.version) ||
    typeof value.description !== "string" ||
    value.description.length > 1000 ||
    !value.rules ||
    typeof value.rules !== "object" ||
    Array.isArray(value.rules)
  )
    throw new Error("Invalid declarative rule pack.");
  const valid = new Set(listRules().map((rule) => rule.id));
  if (
    Object.entries(value.rules).some(
      ([id, severity]) =>
        !valid.has(id) ||
        !["off", "info", "warning", "error"].includes(severity),
    )
  )
    throw new Error("Rule pack is incompatible with this version.");
  return {
    name: value.name,
    version: value.version,
    description: value.description,
    rules: Object.fromEntries(Object.entries(value.rules).sort()),
  };
}
function packBundle(pack) {
  const payload = { schemaVersion: 1, ...validatedPack(pack) };
  return { ...payload, sha256: hash(JSON.stringify(payload)) };
}
async function localJson(root, file) {
  if (!(await isSafeProjectFile(root, file)))
    throw new Error("Expected a regular project JSON file.");
  const absolute = path.resolve(root, file);
  if ((await fs.stat(absolute)).size > 1024 * 1024)
    throw new Error("JSON file exceeds 1 MiB.");
  return JSON.parse(await fs.readFile(absolute, "utf8"));
}
export function validatePackBundle(value) {
  const expected = packBundle(value);
  if (
    value.schemaVersion !== 1 ||
    expected.sha256 !== value.sha256 ||
    Object.keys(value).some((k) => !Object.hasOwn(expected, k))
  )
    throw new Error("Rule pack integrity check failed.");
  return expected;
}
async function readBundle(root, file) {
  return validatePackBundle(await localJson(root, file));
}
async function installPack(root, pack) {
  pack = validatedPack(pack);
  const file = ".cleanser-" + pack.name + "-" + pack.version + ".clns";
  return withProjectWriteLock(root, async () => {
    const handle = await fs.open(path.join(root, file), "wx", 0o600);
    try {
      await handle.writeFile(
        JSON.stringify(
          { cleanser: { version: 1, analysis: { rules: pack.rules } } },
          null,
          2,
        ) + "\n",
      );
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => {});
      await fs.rm(path.join(root, file), { force: true });
      throw error;
    } finally {
      await handle.close().catch(() => {});
    }
    return {
      file,
      activate: "Set cleanser.extends to " + file + " to enable this pack.",
    };
  });
}
export async function managePacks(args, root = process.cwd()) {
  const [action, key, version] = args;
  if (action === "index" && args.length > 1 && args.length <= 2001) {
    const bundles = [];
    for (const file of args.slice(1))
      bundles.push(await readBundle(root, file));
    const { validateRegistryIndex } = await import("./pack-registry.js");
    const index = {
      schemaVersion: 1,
      packs: bundles.map(({ name, version, description, sha256 }) => ({
        name,
        version,
        description,
        sha256,
      })),
    };
    validateRegistryIndex(index);
    return index;
  }
  if (
    [
      "search",
      "remote-show",
      "remote-install",
      "update-check",
      "update",
    ].includes(action)
  ) {
    const { registryOperation } = await import("./pack-registry.js");
    const result = await registryOperation(args, validatePackBundle);
    if (action === "remote-install" || (action === "update" && result.bundle)) {
      const installed = await installPack(root, result.bundle ?? result);
      return { ...installed, version: (result.bundle ?? result).version };
    }
    return result;
  }
  const pack = packs.find(
    (p) => key === p.name || key === p.name + "@" + p.version,
  );
  if (action === "list" && args.length === 1) return packs;
  if (action === "publish" && args.length === 3) {
    const config = await loadConfig(root, { allowDisabled: true });
    return packBundle({
      name: key,
      version,
      description: "Shared Cleanser project rules",
      rules: config.analysis.rules,
    });
  }
  if (["inspect", "import"].includes(action) && args.length === 2) {
    const bundle = await readBundle(root, key);
    return action === "inspect" ? bundle : installPack(root, bundle);
  }
  if (
    !pack ||
    args.length !== 2 ||
    !["show", "install", "export"].includes(action)
  )
    throw new Error(
      "Expected packs list, show/install/export NAME, publish NAME VERSION or inspect/import FILE.",
    );
  validatedPack(pack);
  if (action === "show") return pack;
  if (action === "export") return packBundle(pack);
  return installPack(root, pack);
}

async function checkDependencies(root, metadata, url) {
  if (!metadata.dependencies.length) return;
  if (!(await isSafeProjectFile(root, "package.json")))
    throw new Error("Plugin dependencies require a project manifest.");
  const manifest = await localJson(root, "package.json");
  const missing = getMissingPluginDependencies(
    { name: "trusted-extension", dependencies: metadata.dependencies },
    manifest,
  );
  if (missing.length)
    throw new Error("Undeclared dependencies: " + missing.join(", "));
  const require = createRequire(url);
  for (const dependency of metadata.dependencies) {
    let resolved;
    try {
      resolved = require.resolve(dependency);
    } catch {
      throw new Error("Missing installed dependency: " + dependency);
    }
    const pin = metadata.dependencyVersions[dependency];
    if (!pin) continue;
    let directory = path.dirname(resolved),
      found;
    while (directory !== path.dirname(directory)) {
      try {
        const manifest = JSON.parse(
          await fs.readFile(path.join(directory, "package.json"), "utf8"),
        );
        if (manifest.name === dependency) {
          found = manifest.version;
          break;
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      directory = path.dirname(directory);
    }
    if (found !== pin)
      throw new Error(
        "Dependency version mismatch for " +
          dependency +
          ": expected " +
          pin +
          ", found " +
          (found ?? "unknown"),
      );
  }
}

async function trustedModule(root, config, file, kind) {
  function safeName(name) {
    return (
      typeof name === "string" &&
      name &&
      !path.isAbsolute(name) &&
      !name.split(/[\\/]/).includes("..") &&
      !isProtectedProjectPath(name, config)
    );
  }
  if (!safeName(file) || !(await isSafeProjectFile(root, file)))
    throw new Error("Expected a trusted regular project module.");
  let metadata;
  if (file.endsWith(".json")) {
    const descriptor = await localJson(root, file);
    if (
      descriptor.kind !== kind ||
      typeof descriptor.entry !== "string" ||
      typeof descriptor.sha256 !== "string"
    )
      throw new Error("Invalid trusted extension manifest.");
    metadata = validateExtensionVersion(descriptor);
    if (!safeName(descriptor.entry)) throw new Error("Unsafe extension entry.");
    file = path.posix.join(
      path.posix.dirname(file.replaceAll("\\", "/")),
      descriptor.entry,
    );
    if (!safeName(file) || !(await isSafeProjectFile(root, file)))
      throw new Error("Unsafe extension entry.");
    if ((await fs.stat(path.resolve(root, file))).size > 1024 * 1024)
      throw new Error("Extension entry exceeds 1 MiB.");
    if (hash(await fs.readFile(path.resolve(root, file))) !== descriptor.sha256)
      throw new Error("Extension entry integrity check failed.");
    await checkDependencies(
      root,
      metadata,
      pathToFileURL(path.resolve(root, file)),
    );
  }
  if (!/[.](?:mjs|cjs|js)$/.test(file))
    throw new Error("Expected a trusted regular project module.");
  const url = pathToFileURL(path.resolve(root, file));
  const mod = await import(url.href);
  if (!mod.default) throw new Error("A default export is required.");
  const actual = validateExtensionVersion(mod.default);
  const canonical = (value) =>
    JSON.stringify([
      value.apiVersion,
      value.version,
      [...value.dependencies].sort(),
      Object.entries(value.dependencyVersions).sort(),
    ]);
  if (metadata && canonical(metadata) !== canonical(actual))
    throw new Error("Extension manifest and module version metadata disagree.");
  if (!metadata) await checkDependencies(root, actual, url);
  return { descriptor: mod.default, url };
}

export async function pluginFindings(
  root,
  config,
  file,
  changedFiles,
  onFinding,
) {
  const { descriptor } = await trustedModule(root, config, file, "plugin");
  const plugin = definePlugin(descriptor);
  const findings = [];
  const changed =
    changedFiles &&
    new Set(changedFiles.map((f) => f.split(path.sep).join("/")));
  for (const absolute of await collectProjectFiles(root, config)) {
    const filePath = path.relative(root, absolute).split(path.sep).join("/");
    if (
      !/\.(?:[mc]?[jt]s|[jt]sx)$/i.test(filePath) ||
      (changed && !changed.has(filePath)) ||
      !(await isSafeProjectFile(root, absolute))
    )
      continue;
    const source = await fs.readFile(absolute, "utf8");
    const items = runPlugin(plugin, { source, filePath });
    if (onFinding) {
      if (items.length > 50000)
        throw new Error(
          "Streaming plugin finding limit exceeded for one file.",
        );
      // runPlugin already sorts findings by offset, rule and message.
      for (const item of items) await onFinding(item);
    } else for (const item of items) findings.push(item);
  }
  return findings;
}

export async function previewAdapter(root, file, modulePath) {
  root = path.resolve(root);
  const config = await loadConfig(root);
  if (
    !config.enabled ||
    !isIncludedPath(file, config) ||
    !(await isSafeProjectFile(root, file))
  )
    throw new Error("Adapter target must be an included regular project file.");
  const { descriptor } = await trustedModule(
    root,
    config,
    modulePath,
    "adapter",
  );
  const adapter = defineLanguageAdapter(descriptor);
  const included = await collectProjectFiles(root, config, {
    extensions: new Set(adapter.extensions),
  });
  if (!included.includes(path.resolve(root, file)))
    throw new Error("Adapter target is excluded or ignored.");
  const source = await fs.readFile(path.resolve(root, file), "utf8");
  const formatted = await formatWithLanguageAdapter(adapter, source, file);
  return {
    adapter: adapter.id,
    file,
    changed: formatted !== source,
    diff: createUnifiedDiff(file, source, formatted),
  };
}

// Project-wide custom formatting always goes through the normal write transaction.
export async function runAdapterProject(
  root,
  modulePath,
  { apply = false } = {},
) {
  const config = await loadConfig(root);
  const { descriptor } = await trustedModule(
    root,
    config,
    modulePath,
    "adapter",
  );
  const registry = createLanguageAdapterRegistry([
    defineLanguageAdapter(descriptor),
  ]);
  if (!apply)
    return previewProject({ root, config, adapterRegistry: registry });
  // Explicit approval is required for every target, even with --apply.
  if (!config.approvals)
    throw new Error(
      "Custom adapter writes require explicit file approvals in configuration.",
    );
  return cleanProject({
    root,
    config,
    adapterRegistry: registry,
    automatic: true,
    refreshConfig: async () => {
      const latest = await loadConfig(root);
      if (!latest.approvals)
        throw new Error(
          "Custom adapter writes require explicit file approvals.",
        );
      return latest;
    },
  });
}
