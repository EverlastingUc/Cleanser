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
  assert.equal(action.runs.steps.length, 3);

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
