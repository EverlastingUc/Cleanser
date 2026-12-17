import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));

function readFence(source, heading) {
  const start = source.indexOf(heading);
  assert.notEqual(start, -1, `Missing section: ${heading}`);
  const match = source.slice(start).match(/```yaml\n([\s\S]*?)\n```/u);
  assert.ok(match, `Missing YAML example under ${heading}`);
  return parse(match[1]);
}

test("GitLab CI guide matches the generated starter template", async () => {
  const guide = await fs.readFile(
    path.join(root, "docs", "ci-integrations.md"),
    "utf8",
  );
  const config = readFence(guide, "## GitLab CI");

  assert.equal(config.image, "node:22");
  assert.deepEqual(config.stages, ["test"]);
  assert.deepEqual(config["cleanser-test"].script, [
    "npm ci",
    "npm test",
    "npm run check",
  ]);
  assert.match(guide, /cleanser ci init gitlab/);
});

test("Bitbucket Pipelines guide matches the generated starter template", async () => {
  const guide = await fs.readFile(
    path.join(root, "docs", "ci-integrations.md"),
    "utf8",
  );
  const config = readFence(guide, "## Bitbucket Pipelines");
  const step = config.pipelines.default[0].step;

  assert.equal(config.image, "node:22");
  assert.equal(step.name, "Test and check formatting");
  assert.deepEqual(step.caches, ["node"]);
  assert.deepEqual(step.script, [
    "npm ci",
    "npm test",
    "npm run check",
  ]);
  assert.match(guide, /cleanser ci init bitbucket/);
});

test("CI starter guide documents no-overwrite and read-only limitations", async () => {
  const guide = await fs.readFile(
    path.join(root, "docs", "ci-integrations.md"),
    "utf8",
  );
  assert.match(guide, /refuses to overwrite an existing file/);
  assert.match(guide, /leaves that file unchanged/);
  assert.match(guide, /does not run `clean`/);
  assert.match(guide, /does not authenticate to either provider/);
});
