import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareSarifReport } from "../scripts/prepare-sarif.js";

// Supply the same required fields as Cleanser's SARIF renderer.
function prepareFixture(report, options) {
  for (const run of report.runs ?? []) {
    run.tool ??= { driver: { name: "Cleanser", rules: [{ id: "test-rule" }] } };
    for (const result of run.results ?? []) {
      result.ruleId ??= "test-rule";
      result.message ??= { text: "Finding" };
      for (const location of result.locations ?? []) {
        if (location.physicalLocation)
          location.physicalLocation.region ??= { startLine: 1, startColumn: 1 };
      }
    }
  }
  return prepareSarifReport(report, options);
}

async function createWorkspace(t) {
  const workspaceRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-sarif-"),
  );
  const projectRoot = path.join(workspaceRoot, "packages", "web");
  await fs.mkdir(projectRoot, { recursive: true });
  t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
  return { workspaceRoot, projectRoot };
}

test("SARIF paths become repository-root relative for monorepos", async (t) => {
  const { workspaceRoot, projectRoot } = await createWorkspace(t);
  const sarifPath = path.join(workspaceRoot, ".cleanser-sarif.test");
  const report = {
    version: "2.1.0",
    runs: [
      {
        originalUriBaseIds: {
          SRCROOT: { uri: "file:///workspace/packages/web/" },
        },
        results: [
          {
            locations: [
              {
                physicalLocation: {
                  artifactLocation: {
                    uri: "src/index.js",
                    uriBaseId: "SRCROOT",
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  };

  const prepared = prepareFixture(report, {
    workspaceRoot,
    projectRoot,
    sarifPath,
  });
  const artifact =
    prepared.report.runs[0].results[0].locations[0].physicalLocation
      .artifactLocation;

  assert.equal(prepared.hasFindings, true);
  assert.equal(prepared.file, ".cleanser-sarif.test");
  assert.equal(artifact.uri, "packages/web/src/index.js");
  assert.equal("uriBaseId" in artifact, false);
  assert.equal("originalUriBaseIds" in prepared.report.runs[0], false);
});

test("SARIF preparation handles empty results and rejects unsafe paths", async (t) => {
  const { workspaceRoot, projectRoot } = await createWorkspace(t);
  const sarifPath = path.join(workspaceRoot, ".cleanser-sarif.test");
  const empty = { version: "2.1.0", runs: [{ results: [] }] };
  const prepared = prepareFixture(empty, {
    workspaceRoot,
    projectRoot,
    sarifPath,
  });

  assert.equal(prepared.hasFindings, false);
  assert.throws(
    () =>
      prepareFixture(empty, {
        workspaceRoot,
        projectRoot: path.dirname(workspaceRoot),
        sarifPath,
      }),
    /inside the GitHub workspace/,
  );
  assert.throws(
    () =>
      prepareFixture(
        {
          version: "2.1.0",
          runs: [
            {
              results: [
                {
                  locations: [
                    {
                      physicalLocation: {
                        artifactLocation: { uri: "../outside.js" },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
        { workspaceRoot, projectRoot, sarifPath },
      ),
    /outside the project/,
  );
});

test("SARIF rejects encoded traversal and ambiguous paths", async (t) => {
  const { workspaceRoot, projectRoot } = await createWorkspace(t);
  const options = {
    workspaceRoot,
    projectRoot,
    sarifPath: path.join(workspaceRoot, "report.sarif"),
  };
  for (const uri of [
    "%2e%2e/secret",
    "src%2fsecret",
    "C:\\secret",
    "src/%ZZ",
    "src/a.js?x",
  ]) {
    const report = {
      version: "2.1.0",
      runs: [
        {
          results: [
            {
              locations: [{ physicalLocation: { artifactLocation: { uri } } }],
            },
          ],
        },
      ],
    };
    assert.throws(() => prepareFixture(report, options));
  }
});

test("SARIF rejects invalid rule metadata and deduplicates identical findings", async (t) => {
  const { workspaceRoot, projectRoot } = await createWorkspace(t);
  const options = {
    workspaceRoot,
    projectRoot,
    sarifPath: path.join(workspaceRoot, "report.sarif"),
  };
  const finding = {
    ruleId: "test-rule",
    ruleIndex: 0,
    message: { text: "Finding" },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: "src/a.js" },
          region: { startLine: 3, startColumn: 4 },
        },
      },
    ],
  };
  const report = () => ({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "Cleanser", rules: [{ id: "test-rule" }] } },
        results: [structuredClone(finding), structuredClone(finding)],
      },
    ],
  });
  const valid = prepareSarifReport(report(), options);
  assert.equal(valid.report.runs[0].results.length, 1);
  assert.deepEqual(
    valid.report.runs[0].results[0].locations[0].physicalLocation.region,
    { startLine: 3, startColumn: 4 },
  );
  for (const mutate of [
    (r) => delete r.runs[0].tool,
    (r) => (r.runs[0].results[0].ruleId = "missing"),
    (r) => (r.runs[0].results[0].ruleIndex = 2),
    (r) =>
      (r.runs[0].results[0].locations[0].physicalLocation.region.startLine = 0),
  ]) {
    const invalid = report();
    mutate(invalid);
    assert.throws(() => prepareSarifReport(invalid, options), /SARIF/);
  }
});
