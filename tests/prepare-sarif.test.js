import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareSarifReport } from "../scripts/prepare-sarif.js";

async function createWorkspace(t) {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-sarif-"));
  const projectRoot = path.join(workspaceRoot, "packages", "web");
  await fs.mkdir(projectRoot, { recursive: true });
  t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
  return { workspaceRoot, projectRoot };
}

test("SARIF paths are made repository-root relative for monorepos", async (t) => {
  const { workspaceRoot, projectRoot } = await createWorkspace(t);
  const sarifPath = path.join(workspaceRoot, ".cleanser-sarif.test");
  const report = {
    version: "2.1.0",
    runs: [{
      originalUriBaseIds: { SRCROOT: { uri: "file:///workspace/packages/web/" } },
      results: [{
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: "src/index.js", uriBaseId: "SRCROOT" },
          },
        }],
      }],
    }],
  };

  const prepared = prepareSarifReport(report, {
    workspaceRoot,
    projectRoot,
    sarifPath,
  });

  assert.equal(prepared.hasFindings, true);
  assert.equal(prepared.file, ".cleanser-sarif.test");
  assert.equal(
    prepared.report.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri,
    "packages/web/src/index.js",
  );
  assert.equal(
    "uriBaseId" in prepared.report.runs[0].results[0].locations[0].physicalLocation.artifactLocation,
    false,
  );
  assert.equal("originalUriBaseIds" in prepared.report.runs[0], false);
});

test("SARIF preparation reports an empty analysis and rejects paths outside the workspace", async (t) => {
  const { workspaceRoot, projectRoot } = await createWorkspace(t);
  const sarifPath = path.join(workspaceRoot, ".cleanser-sarif.test");
  const empty = { version: "2.1.0", runs: [{ results: [] }] };
  const prepared = prepareSarifReport(empty, {
    workspaceRoot,
    projectRoot,
    sarifPath,
  });
  assert.equal(prepared.hasFindings, false);

  assert.throws(
    () => prepareSarifReport(empty, {
      workspaceRoot,
      projectRoot: path.dirname(workspaceRoot),
      sarifPath,
    }),
    /inside the GitHub workspace/,
  );
  assert.throws(
    () => prepareSarifReport({
      version: "2.1.0",
      runs: [{
        results: [{
          locations: [{
            physicalLocation: { artifactLocation: { uri: "../outside.js" } },
          }],
        }],
      }],
    }, {
      workspaceRoot,
      projectRoot,
      sarifPath,
    }),
    /outside the project/,
  );
});
