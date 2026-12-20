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

function normalizeArtifactUri(uri) {
  if (
    /[\\\\?#\r\n]/u.test(uri) ||
    uri.startsWith("/") ||
    /^[a-z][a-z0-9+.-]*:/iu.test(uri)
  )
    throw new Error("SARIF contains a source path outside the project.");
  const segments = uri
    .split("/")
    .map((segment) => {
      let decoded;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        throw new Error("SARIF contains an invalid source URI.");
      }
      if (!decoded || decoded === ".." || /[\\\\/\x00-\x1f:]/u.test(decoded))
        throw new Error("SARIF contains a source path outside the project.");
      return decoded;
    })
    .filter((segment) => segment !== ".");
  if (!segments.length) throw new Error("SARIF contains an empty source path.");
  return segments.map(encodeURIComponent).join("/");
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
    throw new TypeError("Cleanser did not produce a valid SARIF 2.1.0 report.");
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
    const driver = run?.tool?.driver;
    if (
      !driver ||
      typeof driver.name !== "string" ||
      !driver.name.trim() ||
      !Array.isArray(driver.rules) ||
      !Array.isArray(run.results)
    ) {
      throw new TypeError(
        "Each SARIF run requires a tool driver, rules and results.",
      );
    }
    const ruleIds = driver.rules.map((rule) => rule?.id);
    if (
      ruleIds.some((id) => typeof id !== "string" || !id.trim()) ||
      new Set(ruleIds).size !== ruleIds.length
    )
      throw new TypeError("SARIF rule IDs must be nonempty and unique.");
    const seen = new Set();
    const results = [];
    for (const result of run.results) {
      if (
        !result ||
        typeof result.ruleId !== "string" ||
        !ruleIds.includes(result.ruleId) ||
        (result.ruleIndex !== undefined &&
          (!Number.isInteger(result.ruleIndex) ||
            ruleIds[result.ruleIndex] !== result.ruleId)) ||
        typeof result.message?.text !== "string" ||
        !Array.isArray(result.locations) ||
        !result.locations.length
      )
        throw new TypeError(
          "SARIF result requires a known rule ID, message and location.",
        );
      for (const location of result.locations ?? []) {
        const artifact = location.physicalLocation?.artifactLocation;
        const region = location.physicalLocation?.region;
        if (
          !artifact ||
          typeof artifact.uri !== "string" ||
          !region ||
          !Number.isSafeInteger(region.startLine) ||
          region.startLine < 1 ||
          (region.startColumn !== undefined &&
            (!Number.isSafeInteger(region.startColumn) ||
              region.startColumn < 1))
        )
          throw new TypeError(
            "SARIF location requires a source URI and valid region.",
          );
        const normalized = normalizeArtifactUri(artifact.uri);
        artifact.uri = projectPrefix
          ? projectPrefix + "/" + normalized
          : normalized;
        delete artifact.uriBaseId;
      }
      const key = JSON.stringify([
        result.ruleId,
        result.message,
        result.locations,
      ]);
      if (!seen.has(key)) {
        seen.add(key);
        results.push(result);
      }
    }
    run.results = results;
    resultCount += results.length;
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
