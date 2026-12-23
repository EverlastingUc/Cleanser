import { readCachedText } from "./file-cache.js";
import path from "node:path";
import {
  collectProjectFiles,
  compareAstEquivalence,
  isSafeProjectFile,
  formatSource,
  resolveFileConfig,
} from "./cleaner.js";
import {
  compareLanguageCompilerOutput,
  compareProjectCompilerOutput,
} from "./compiler-compare.js";

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export async function verifyDeterministicFormatting({
  config,
  root = process.cwd(),
  compilerOutput = false,
} = {}) {
  if (typeof compilerOutput !== "boolean") {
    throw new TypeError("Compiler-output comparison must be a boolean.");
  }
  const absoluteRoot = path.resolve(root);
  const files = await collectProjectFiles(absoluteRoot, config);
  const results = [];
  const replacements = new Map();

  for (const absolutePath of files) {
    const filePath = path
      .relative(absoluteRoot, absolutePath)
      .split(path.sep)
      .join("/");
    try {
      if (!(await isSafeProjectFile(absoluteRoot, absolutePath))) {
        throw new Error("File is no longer a regular file inside the project.");
      }
      const source = await readCachedText(absolutePath);
      const fileConfig = resolveFileConfig(config, filePath);
      const first = await formatSource(source, absolutePath, fileConfig);
      const second = await formatSource(source, absolutePath, fileConfig);
      const stable = await formatSource(first, absolutePath, fileConfig);
      const result = {
        filePath,
        status:
          first === second && first === stable
            ? "deterministic"
            : "nondeterministic",
      };
      if (first !== source) {
        if (compilerOutput) replacements.set(absolutePath, first);
        const comparison = await compareAstEquivalence(
          source,
          first,
          absolutePath,
          fileConfig,
        );
        if (!comparison.equivalent) {
          throw new Error(
            `Source equivalence check failed: ${comparison.difference}`,
          );
        }
      }
      if (compilerOutput) {
        const comparison = await compareLanguageCompilerOutput(
          source,
          first,
          absolutePath,
          { projectRoot: absoluteRoot },
        );
        if (comparison.applicable) {
          result.compilerOutputEquivalent = comparison.equivalent;
          result.compilerOutputMethod = comparison.method;
          if (comparison.status)
            result.compilerOutputStatus = comparison.status;
          if (comparison.phase) {
            result.compilerPhase = comparison.phase;
            if (comparison.diagnostic)
              result.compilerDiagnostic = {
                filePath,
                ...comparison.diagnostic,
              };
          }
          if (!comparison.equivalent) {
            result.compilerOutputDifference = comparison.difference;
            result.status = comparison.phase
              ? "error"
              : comparison.status === "unavailable"
                ? "compiler-unavailable"
                : "compiler-output-mismatch";
          }
        }
      }
      results.push(result);
    } catch (error) {
      results.push({
        filePath,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  results.sort((left, right) => compareText(left.filePath, right.filePath));
  const summary = {
    filesScanned: results.length,
    deterministic: results.filter((item) => item.status === "deterministic")
      .length,
    nondeterministic: results.filter(
      (item) => item.status === "nondeterministic",
    ).length,
    errors: results.filter((item) => item.status === "error").length,
  };
  if (compilerOutput) {
    summary.compilerFilesScanned = results.filter(
      (item) =>
        Object.hasOwn(item, "compilerOutputEquivalent") &&
        item.compilerOutputStatus !== "unavailable",
    ).length;
    summary.compilerUnavailable = results.filter(
      (item) => item.status === "compiler-unavailable",
    ).length;
    summary.compilerMismatches = results.filter(
      (item) => item.status === "compiler-output-mismatch",
    ).length;
  }

  if (compilerOutput) {
    try {
      const project = await compareProjectCompilerOutput(
        absoluteRoot,
        replacements,
      );
      if (project.configured) {
        summary.compilerProject = project;
        if (!project.equivalent) summary.compilerMismatches += 1;
      }
    } catch (error) {
      summary.compilerProject = {
        configured: true,
        equivalent: false,
        differences: [error.message],
      };
      summary.compilerMismatches += 1;
    }
  }
  return { files: results, summary };
}
