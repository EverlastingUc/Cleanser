import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { generateProject } from "./lib/generator.js";
import { loadConfig } from "../src/config.js";
import { analyzeProject } from "../src/analyzer.js";
import { buildDependencyGraph } from "../src/dependency-graph.js";
import { inspectWorkspaces } from "../src/workspaces.js";

async function measure(operation) {
  const before = process.memoryUsage().rss,
    start = performance.now();
  let peak = before;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 10);
  try {
    const result = await operation();
    return {
      milliseconds: Math.round(performance.now() - start),
      rssPeakMiB: Math.round(
        Math.max(peak, process.memoryUsage().rss) / (1024 * 1024),
      ),
      count: Array.isArray(result) ? result.length : result.nodes.length,
    };
  } finally {
    clearInterval(timer);
  }
}
const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-scale-"));
try {
  const runs = [];
  for (const files of [25, 250]) {
    const dir = path.join(root, "files-" + files);
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, ".cleanser.clns"),
      "cleanser:\n  version: 1\n",
    );
    const { written } = await generateProject(dir, { files, linesPerFile: 12 });
    const config = await loadConfig(dir);
    const cold = await measure(() =>
      buildDependencyGraph({ root: dir, config, cache: true }),
    );
    const warm = await measure(() =>
      buildDependencyGraph({ root: dir, config, cache: true }),
    );
    const changed = await measure(() =>
      analyzeProject({
        root: dir,
        config,
        changedFiles: written.slice(0, Math.max(1, Math.floor(files / 20))),
        cache: true,
      }),
    );
    runs.push({ files, cold, warm, changed });
  }
  const monorepo = path.join(root, "monorepo");
  await fs.mkdir(monorepo);
  await fs.writeFile(
    path.join(monorepo, "package.json"),
    JSON.stringify({ workspaces: ["packages/*"] }),
  );
  for (const name of ["a", "b", "c"]) {
    const dir = path.join(monorepo, "packages", name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name }),
    );
    await fs.writeFile(
      path.join(dir, ".cleanser.clns"),
      "cleanser:\n  version: 1\n",
    );
    await generateProject(dir, { files: 25, linesPerFile: 12 });
  }
  const workspaces = await measure(() =>
    inspectWorkspaces(monorepo, "analyze"),
  );
  console.log(
    JSON.stringify(
      { node: process.version, platform: process.platform, runs, workspaces },
      null,
      2,
    ),
  );
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
