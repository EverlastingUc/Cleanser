import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));

test("consumer GitHub Action is a read-only composite check", async () => {
  const action = parse(
    await fs.readFile(path.join(root, "action.yml"), "utf8"),
  );

  assert.equal(action.runs.using, "composite");
  assert.equal(action.inputs["node-version"].default, "22");
  assert.equal(action.inputs["project-directory"].default, ".");
  assert.equal(action.runs.steps.length, 6);

  const setup = action.runs.steps[0];
  assert.equal(setup.uses, "actions/setup-node@v7");
  assert.equal(setup.with["node-version"], "${{ inputs.node-version }}");

  const install = action.runs.steps[1];
  assert.equal(install.workingDirectory, undefined);
  assert.equal(install["working-directory"], "${{ github.action_path }}");
  assert.match(install.run, /npm ci --omit=dev/);

  const check = action.runs.steps[2];
  assert.equal(check["working-directory"], "${{ inputs.project-directory }}");
  assert.equal(check.env.CLEANSER_ACTION_PATH, "${{ github.action_path }}");
  assert.match(check.run, /src\/cli\.js" check/);
  assert.doesNotMatch(check.run, /\bclean\b/);
});

test("CI executes the consumer GitHub Action before packaging", async () => {
  const workflow = parse(
    await fs.readFile(
      path.join(root, ".github", "workflows", "test.yml"),
      "utf8",
    ),
  );
  const job = workflow.jobs["consumer-action"];
  assert.equal(job.needs, "test");
  assert.ok(job.steps.some((step) => step.uses === "./"));
  assert.ok(workflow.jobs.package.needs.includes("consumer-action"));
});

test("consumer GitHub Action gates SARIF generation and upload behind explicit inputs", async () => {
  const action = parse(
    await fs.readFile(path.join(root, "action.yml"), "utf8"),
  );
  assert.equal(action.inputs["upload-sarif"].default, "false");
  assert.equal(action.inputs["fail-on-findings"].default, "false");
  assert.equal(action.inputs["sarif-category"].default, "cleanser");
  assert.equal(
    action.outputs["has-findings"].value,
    "${{ steps.sarif.outputs.has-findings }}",
  );

  const sarif = action.runs.steps[3];
  assert.equal(sarif.id, "sarif");
  assert.ok(sarif.if.includes("upload-sarif"));
  assert.ok(sarif.if.includes("fail-on-findings"));
  assert.ok(sarif.run.includes("report --format=sarif"));
  assert.ok(sarif.run.includes("GITHUB_OUTPUT"));
  assert.ok(sarif.run.includes("JSON.parse"));
  assert.ok(sarif.run.includes("report.version !== \"2.1.0\""));
  assert.ok(sarif.run.includes("run.results.length > 0"));

  const upload = action.runs.steps[4];
  assert.equal(upload.uses, "github/codeql-action/upload-sarif@v4");
  assert.equal(upload.if, "inputs.upload-sarif == 'true'");
  assert.ok(upload.with.category.includes("sarif-category"));

  const fail = action.runs.steps[5];
  assert.ok(fail.if.includes("fail-on-findings"));
  assert.ok(fail.run.includes("exit 1"));
});
