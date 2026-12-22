import fs from "node:fs/promises";
import path from "node:path";
import { isSafeProjectFile, matchesPattern } from "./cleaner.js";
import { loadConfig, getConfigFile } from "./config.js";
import { analyzeProject } from "./analyzer.js";
import { auditProject } from "./project-audit.js";

const ignored = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  "coverage",
  ".cleanser-cache",
  ".cleanser-backups",
  ".cleanser-history",
  ".cleanser-journal",
]);
async function manifest(root, file) {
  if (!(await isSafeProjectFile(root, file))) return undefined;
  const absolute = path.join(root, file);
  if ((await fs.stat(absolute)).size > 1024 * 1024)
    throw new Error("Workspace manifest exceeds 1 MiB.");
  const value = JSON.parse(await fs.readFile(absolute, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid workspace manifest.");
  return value;
}
export async function discoverWorkspaces(root = process.cwd()) {
  root = path.resolve(root);
  const main = await manifest(root, "package.json");
  const patterns = Array.isArray(main?.workspaces)
    ? main.workspaces
    : main?.workspaces?.packages;
  if (
    !Array.isArray(patterns) ||
    patterns.length > 128 ||
    patterns.some(
      (p) =>
        typeof p !== "string" ||
        !p ||
        path.isAbsolute(p) ||
        p.startsWith("!") ||
        /[:\\]/.test(p) ||
        p.split("/").includes(".."),
    )
  )
    throw new Error(
      "Expected supported npm workspace glob patterns in package.json.",
    );
  const pending = ["."],
    packages = [];
  let visited = 0;
  while (pending.length) {
    if (++visited > 10000)
      throw new Error("Workspace discovery directory limit exceeded.");
    const current = pending.pop();
    const entries = await fs.readdir(path.join(root, current), {
      withFileTypes: true,
    });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    if (
      current !== "." &&
      /^[A-Za-z0-9_@./ -]+$/.test(current) &&
      patterns.some((pattern) => matchesPattern(current, pattern)) &&
      entries.some((e) => e.name === "package.json" && e.isFile())
    ) {
      const value = await manifest(
        root,
        path.posix.join(current, "package.json"),
      );
      if (value) {
        let config;
        try {
          config = await getConfigFile(path.join(root, current));
        } catch (error) {
          if (!error.message.startsWith("Missing ")) config = null;
        }
        packages.push({
          path: current,
          name: typeof value.name === "string" ? value.name : current,
          config: config ?? null,
        });
      }
      if (packages.length > 256)
        throw new Error("Workspace package limit exceeded.");
    }
    for (const entry of entries)
      if (
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        !ignored.has(entry.name)
      )
        pending.push(path.posix.join(current, entry.name));
  }
  return packages.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}
export async function inspectWorkspaces(root = process.cwd(), mode = "list") {
  if (!["list", "analyze", "audit"].includes(mode))
    throw new Error("Expected workspace list, analyze or audit.");
  root = path.resolve(root);
  const packages = await discoverWorkspaces(root);
  if (mode === "list") return packages;
  const results = [];
  for (const pkg of packages) {
    const directory = path.join(root, pkg.path);
    // Nested declared packages have independent roots. Avoid double-counting
    // rather than silently using the parent's configuration for a child.
    const nested = packages
      .filter((other) => other.path.startsWith(pkg.path + "/"))
      .map((other) => path.posix.relative(pkg.path, other.path));
    if (!pkg.config) {
      results.push({
        ...pkg,
        status: "skipped",
        reason: "Missing or invalid package-local configuration.",
      });
      continue;
    }
    try {
      const config = await loadConfig(directory, { allowDisabled: true });
      if (!config.enabled) {
        results.push({
          ...pkg,
          status: "skipped",
          reason: "Package configuration is disabled.",
        });
        continue;
      }
      config.files.exclude.push(...nested.map((dir) => dir + "/**"));
      const findings =
        mode === "audit"
          ? (
              await auditProject({
                root: directory,
                excludeDirectories: nested,
              })
            ).findings
          : await analyzeProject({ root: directory, config });
      results.push({ ...pkg, status: "checked", findings });
    } catch (error) {
      results.push({ ...pkg, status: "error", message: error.message });
    }
  }
  return results;
}
