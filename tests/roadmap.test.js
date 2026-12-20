import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { parse } from "yaml";
import { validateRoadmap } from "../scripts/check-roadmap.js";

test("roadmap covers each partial feature exactly once", async () => {
  const catalogue = JSON.parse(
    await fs.readFile(
      new URL("../feature-catalogue.json", import.meta.url),
      "utf8",
    ),
  );
  const roadmap = await fs.readFile(
    new URL("../ROADMAP.md", import.meta.url),
    "utf8",
  );
  assert.deepEqual(validateRoadmap(catalogue, roadmap).errors, []);
  const release = validateRoadmap(catalogue, roadmap, true);
  if (release.partial || release.planned)
    assert.match(release.errors.at(-1), /Release blocked/);
});

test("roadmap validation rejects missing, duplicate and mismatched entries", () => {
  const catalogue = {
    features: [
      { id: 1, name: "First", status: "Partial" },
      { id: 2, name: "Second", status: "Partial" },
    ],
  };
  const result = validateRoadmap(
    catalogue,
    "- #1 **Wrong**.\n- #1 **Wrong**.\n- #3 **Extra**.",
  );
  assert.ok(result.errors.some((e) => e.includes("Duplicate")));
  assert.ok(result.errors.some((e) => e.includes("Name mismatch")));
  assert.ok(result.errors.some((e) => e.includes("Missing roadmap entry #2")));
  assert.ok(result.errors.some((e) => e.includes("not Partial")));
});

test("manual release preflight is read-only and stable asset uploads require the roadmap gate", async () => {
  const workflow = parse(
    await fs.readFile(
      new URL("../.github/workflows/release.yml", import.meta.url),
      "utf8",
    ),
  );
  assert.ok(Object.hasOwn(workflow.on, "workflow_dispatch"));
  assert.deepEqual(workflow.on.release.types, ["published"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });

  const { preflight, package: packaging } = workflow.jobs;
  assert.equal(preflight.if, "github.event_name == 'workflow_dispatch'");
  assert.equal(preflight.permissions, undefined);
  assert.deepEqual(
    preflight.steps.flatMap(({ run }) => (run ? [run] : [])),
    ["npm run roadmap:release"],
  );

  assert.equal(packaging.if, "github.event_name == 'release'");
  const gate = packaging.steps.findIndex(
    ({ run }) => run === "npm run roadmap:release",
  );
  const upload = packaging.steps.findIndex(({ run }) =>
    run?.startsWith("gh release upload "),
  );
  assert.ok(gate >= 0 && gate < upload);
  assert.equal(
    packaging.steps[gate].if,
    "github.event.release.prerelease == false",
  );
  assert.notEqual(packaging.steps[gate]["continue-on-error"], true);
  assert.equal(packaging.steps[upload].if, undefined);
});
