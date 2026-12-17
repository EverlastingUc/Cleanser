import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

function assertInside(root, target, label) {
  const relative = path.relative(root, target);
  if (
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative) ||
    relative.includes("\n") ||
    relative.includes("\r")
  ) {
    throw new Error(label + " must be inside the GitHub workspace.");
  }
  return relative;
}

export function prepareSarifReport(
  report,
  { workspaceRoot, projectRoot, sarifPath },
) {
  if (
    !report ||
    report.version !== "2.1.0" ||
    !Array.isArray(report.runs) ||
    report.runs.length === 0
  ) {
    throw new TypeError(
      "Cleanser did not produce a valid SARIF 2.1.0 report.",
    );
  }

  const workspace = fs.realpathSync(workspaceRoot);
  const project = fs.realpathSync(projectRoot);
  const absoluteSarifFile = path.resolve(sarifPath);
  const sarifFile = path.join(
    fs.realpathSync(path.dirname(absoluteSarifFile)),
    path.basename(absoluteSarifFile),
  );
  const projectRelative = assertInside(
    workspace,
    project,
    "The project directory",
  );
  const sarifRelative = assertInside(
    workspace,
    sarifFile,
    "The SARIF report path",
  );
  const projectPrefix = projectRelative
    .split(path.sep)
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");

  let resultCount = 0;
  for (const run of report.runs) {
    if (!Array.isArray(run.results)) {
      throw new TypeError("Each SARIF run must contain a results array.");
    }
    resultCount += run.results.length;
    for (const result of run.results) {
      for (const location of result.locations ?? []) {
        const artifact = location.physicalLocation?.artifactLocation;
        if (!artifact || typeof artifact.uri !== "string") continue;
        const uri = artifact.uri.replace(/^\.\//, "");
        const normalized = path.posix.normalize(uri);
        if (
          uri.length === 0 ||
          uri.startsWith("/") ||
          /^[a-z][a-z0-9+.-]*:/i.test(uri) ||
          normalized === ".." ||
          normalized.startsWith("../")
        ) {
          throw new Error("SARIF contains a source path outside the project.");
        }
        artifact.uri = projectPrefix
          ? projectPrefix + "/" + normalized
          : normalized;
        delete artifact.uriBaseId;
      }
    }
    // GitHub code scanning expects source URIs relative to the checkout root.
    delete run.originalUriBaseIds;
  }

  return {
    report,
    hasFindings: resultCount > 0,
    file: sarifRelative.split(path.sep).join("/"),
  };
}

async function main() {
  const sarifPath = process.argv[2];
  const workspaceRoot = process.env.GITHUB_WORKSPACE;
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!sarifPath || !workspaceRoot || !outputPath) {
    throw new Error(
      "Expected SARIF path, GITHUB_WORKSPACE, and GITHUB_OUTPUT.",
    );
  }

  const projectRoot = process.cwd();
  const report = JSON.parse(fs.readFileSync(sarifPath, "utf8"));
  const prepared = prepareSarifReport(report, {
    workspaceRoot,
    projectRoot,
    sarifPath,
  });
  fs.writeFileSync(sarifPath, JSON.stringify(prepared.report, null, 2) + "\n");
  fs.appendFileSync(
    outputPath,
    "file=" +
      prepared.file +
      "\n" +
      "has-findings=" +
      prepared.hasFindings +
      "\n",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error("Cleanser SARIF preparation failed: " + error.message);
    process.exitCode = 1;
  });
}
