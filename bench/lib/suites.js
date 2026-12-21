// Measures the real public Cleanser pipelines on deterministic synthetic repos.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../src/config.js";
import { cleanProject, previewProject } from "../../src/cleaner.js";
import { analyzeProject } from "../../src/analyzer.js";
import { buildDependencyGraph } from "../../src/dependency-graph.js";
import { reportCleanupScore } from "../../src/score.js";
import { runFormatSnapshot } from "../../src/snapshots.js";
import {
  measure,
  readPositiveInteger,
  makeTempRoot,
  removeTempRoot,
  withMemorySampling,
} from "./harness.js";
import { generateProject, touchFiles } from "./generator.js";

const templatePath = fileURLToPath(
  new URL("../../templates/cleanser.clns", import.meta.url),
);

async function createBenchProject(root, options) {
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    await fs.readFile(templatePath, "utf8"),
  );
  const manifest = await generateProject(root, options);
  const config = await loadConfig(root);
  return { config, manifest };
}

/** Baseline scan throughput: repeated read-only clean passes (no writes). */
export async function suiteScanThroughput({ files, runs, linesPerFile }) {
  const root = await makeTempRoot("cleanser-bench-scan-");
  try {
    const { config } = await createBenchProject(root, { files, linesPerFile });
    // Warmup + first pass to prime module loading and caches.
    const warm = await cleanProject({ root, config, write: false });
    const { summary } = await measure(runs, () =>
      cleanProject({ root, config, write: false }),
    );
    const perFileMs = Number(
      (summary.medianMs / Math.max(warm.length, 1)).toFixed(3),
    );
    return {
      suite: "scan-throughput",
      filesScanned: warm.length,
      ...summary,
      medianMsPerFile: perFileMs,
    };
  } finally {
    await removeTempRoot(root);
  }
}

/** Analyze pipeline timing plus peak RSS memory profile. */
export async function suiteAnalyzeProfile({ files, runs, linesPerFile }) {
  const root = await makeTempRoot("cleanser-bench-analyze-");
  try {
    const { config } = await createBenchProject(root, { files, linesPerFile });
    const { value, memory } = await withMemorySampling(async () => {
      const findings = await analyzeProject({ root, config });
      const graph = await buildDependencyGraph({ root, config });
      return { findings: findings.length, edges: graph.edges.length };
    });
    // Repeat analysis for stable medians (module cache is process-wide).
    const { summary } = await measure(Math.max(1, runs - 1), () =>
      analyzeProject({ root, config }),
    );
    return {
      suite: "analyze-profile",
      filesAnalyzed: files,
      findings: value.findings,
      dependencyEdges: value.edges,
      ...summary,
      memory,
    };
  } finally {
    await removeTempRoot(root);
  }
}

/** Full-pipeline composite: preview + analyze + score + snapshot check. */
export async function suiteCompositePipeline({ files, runs, linesPerFile }) {
  const root = await makeTempRoot("cleanser-bench-composite-");
  try {
    const { config } = await createBenchProject(root, { files, linesPerFile });
    await runFormatSnapshot({ root, config, update: true });
    const { summary } = await measure(runs, async () => {
      await previewProject({ root, config });
      await analyzeProject({ root, config });
      await reportCleanupScore({ root, config });
      return runFormatSnapshot({ root, config });
    });
    return { suite: "composite-pipeline", files, ...summary };
  } finally {
    await removeTempRoot(root);
  }
}

/**
 * Incremental vs full analysis comparison using the existing changedFiles
 * API surface. Establishes the expected scaling shape for incremental work.
 */
export async function suiteIncrementalVsFull({
  files,
  runs,
  linesPerFile,
  changedRatio = 0.05,
}) {
  const root = await makeTempRoot("cleanser-bench-incremental-");
  try {
    const { config, manifest } = await createBenchProject(root, {
      files,
      linesPerFile,
    });
    const changedCount = Math.max(
      1,
      Math.round(manifest.written.length * changedRatio),
    );
    const changed = manifest.written.slice(0, changedCount);
    await touchFiles(root, changed);
    const full = await measure(Math.max(1, runs - 1), () =>
      analyzeProject({ root, config }),
    );
    const incremental = await measure(Math.max(1, runs - 1), () =>
      analyzeProject({ root, config, changedFiles: changed }),
    );
    return {
      suite: "incremental-vs-full",
      files,
      changedFiles: changed.length,
      fullMedianMs: full.summary.medianMs,
      incrementalMedianMs: incremental.summary.medianMs,
      speedup: Number(
        (
          full.summary.medianMs / Math.max(incremental.summary.medianMs, 0.01)
        ).toFixed(2),
      ),
    };
  } finally {
    await removeTempRoot(root);
  }
}

export const suites = [
  suiteScanThroughput,
  suiteAnalyzeProfile,
  suiteCompositePipeline,
  suiteIncrementalVsFull,
];

export async function runAllSuites({
  files = readPositiveInteger("CLEANSER_BENCH_FILES", 150, 5000),
  runs = readPositiveInteger("CLEANSER_BENCH_RUNS", 3, 20),
  linesPerFile = readPositiveInteger("CLEANSER_BENCH_LINES", 40, 500),
} = {}) {
  const results = [];
  for (const suite of suites) {
    results.push(await suite({ files, runs, linesPerFile }));
  }
  return {
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
    },
    parameters: { files, runs, linesPerFile },
    results,
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runAllSuites()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error(error.stack ?? error.message);
      process.exitCode = 1;
    });
}
