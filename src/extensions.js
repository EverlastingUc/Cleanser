import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import {
  definePlugin,
  runPlugin,
  getMissingPluginDependencies,
} from "./plugin-api.js";
import {
  defineLanguageAdapter,
  formatWithLanguageAdapter,
} from "./language-adapters.js";
import {
  isIncludedPath,
  isSafeProjectFile,
  isProtectedProjectPath,
  collectProjectFiles,
  createUnifiedDiff,
  withProjectWriteLock,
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
export async function managePacks(args, root = process.cwd()) {
  const [action, key] = args;
  const valid = new Set(listRules().map((rule) => rule.id));
  const pack = packs.find(
    (p) => key === p.name || key === p.name + "@" + p.version,
  );
  if (action === "list" && args.length === 1) return packs;
  if (!pack || args.length !== 2 || !["show", "install"].includes(action))
    throw new Error(
      "Expected packs list, show NAME or install NAME[@VERSION].",
    );
  if (Object.keys(pack.rules).some((id) => !valid.has(id)))
    throw new Error("Rule pack is incompatible with this version.");
  if (action === "show") return pack;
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
    } finally {
      await handle.close();
    }
    return {
      file,
      activate: "Set cleanser.extends to " + file + " to enable this pack.",
    };
  });
}

async function trustedModule(root, config, file) {
  if (
    !file ||
    path.isAbsolute(file) ||
    file.split(/[\\/]/).includes("..") ||
    !/[.](?:mjs|cjs|js)$/.test(file) ||
    isProtectedProjectPath(file, config) ||
    !(await isSafeProjectFile(root, file))
  )
    throw new Error("Expected a trusted regular project module.");
  const url = pathToFileURL(path.resolve(root, file));
  const mod = await import(url.href);
  if (!mod.default) throw new Error("A default export is required.");
  return { descriptor: mod.default, url };
}

export async function pluginFindings(
  root,
  config,
  file,
  changedFiles,
  onFinding,
) {
  const { descriptor, url } = await trustedModule(root, config, file);
  const plugin = definePlugin(descriptor);
  if (plugin.dependencies.length) {
    if (!(await isSafeProjectFile(root, "package.json")))
      throw new Error("Plugin dependencies require a project manifest.");
    const manifest = JSON.parse(
      await fs.readFile(path.join(root, "package.json"), "utf8"),
    );
    const missing = getMissingPluginDependencies(plugin, manifest);
    if (missing.length)
      throw new Error("Undeclared dependencies: " + missing.join(", "));
    const require = createRequire(url);
    for (const dep of plugin.dependencies) require.resolve(dep);
  }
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
  const config = await loadConfig(root);
  if (
    !config.enabled ||
    !isIncludedPath(file, config) ||
    !(await isSafeProjectFile(root, file))
  )
    throw new Error("Adapter target must be an included regular project file.");
  const { descriptor } = await trustedModule(root, config, modulePath);
  const adapter = defineLanguageAdapter(descriptor);
  const source = await fs.readFile(path.resolve(root, file), "utf8");
  const formatted = await formatWithLanguageAdapter(adapter, source, file);
  return {
    adapter: adapter.id,
    file,
    changed: formatted !== source,
    diff: createUnifiedDiff(file, source, formatted),
  };
}
