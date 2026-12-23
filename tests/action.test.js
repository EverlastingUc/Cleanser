import test from "node:test";
import { execFileSync } from "node:child_process";
import os from "node:os";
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
  assert.equal(action.runs.steps.length, 10);

  const setup = action.runs.steps[1];
  assert.equal(setup.uses, "actions/setup-node@v7");
  assert.equal(setup.with["node-version"], "${{ inputs.node-version }}");

  const install = action.runs.steps[2];
  assert.equal(install.workingDirectory, undefined);
  assert.equal(install["working-directory"], "${{ github.action_path }}");
  assert.match(install.run, /npm ci --omit=dev/);

  const check = action.runs.steps[3];
  assert.equal(check["working-directory"], "${{ inputs.project-directory }}");
  assert.equal(check.env.CLEANSER_ACTION_PATH, "${{ github.action_path }}");
  assert.match(check.run, /src\/cli\.js" check/);
  assert.doesNotMatch(check.run, /\bclean\b/);
});

test("npm caching passes a normalized action lockfile even for a local ./ checkout", async (t) => {
  const action = parse(
    await fs.readFile(path.join(root, "action.yml"), "utf8"),
  );
  const step = action.runs.steps.find((s) => s.id === "npm-lock");
  assert.ok(step);
  const workspace = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser action "),
  );
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  // Windows runners use Git Bash for composite bash steps.
  const bash =
    process.platform === "win32"
      ? path.resolve(
          execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
          "../../../bin/bash.exe",
        )
      : "bash";
  for (const folder of [
    workspace,
    path.join(workspace, "actions", "Cleanser", "main"),
  ]) {
    await fs.mkdir(folder, { recursive: true });
    const lock = path.join(folder, "package-lock.json");
    await fs.writeFile(lock, "{}");
    const output = path.join(workspace, "step-output");
    await fs.writeFile(output, "");
    const actionPath = folder + "/./";
    execFileSync(
      bash,
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run],
      {
        cwd: actionPath,
        env: {
          ...process.env,
          GITHUB_OUTPUT: output,
          GITHUB_ACTION_PATH: actionPath,
          RUNNER_OS: process.platform === "win32" ? "Windows" : "Linux",
        },
      },
    );
    const line = (await fs.readFile(output, "utf8")).trim();
    assert.match(line, /^path=.+\/package-lock\.json$/);
    const resolved = line.slice("path=".length);
    assert.doesNotMatch(resolved, /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/);
    assert.equal(await fs.realpath(resolved), await fs.realpath(lock));
  }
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

test("CI checks both Node versions on the same macOS runner", async () => {
  const workflow = parse(
    await fs.readFile(
      path.join(root, ".github", "workflows", "test.yml"),
      "utf8",
    ),
  );
  const job = workflow.jobs.test;
  const matrix = job.strategy.matrix;
  assert.deepEqual(matrix.node, [20, 22]);
  assert.deepEqual(matrix.os, [
    "ubuntu-latest",
    "windows-latest",
    "macos-latest",
  ]);
  assert.deepEqual(matrix.exclude, [{ os: "macos-latest", node: 22 }]);
  const macSteps = job.steps.filter(
    (s) => s.if === "matrix.os == 'macos-latest'",
  );
  assert.equal(macSteps[0].with["node-version"], 22);
  assert.deepEqual(
    macSteps.slice(1).map((s) => s.run),
    [
      "npm ci",
      "npm test",
      "npm run check",
      "npm run roadmap:check",
      "npm run docs:api:check",
    ],
  );
  assert.ok(job.steps.some((s) => s.run === "npm test" && !s.if));
});

test("consumer GitHub Action gates SARIF generation and upload behind explicit inputs", async () => {
  const action = parse(
    await fs.readFile(path.join(root, "action.yml"), "utf8"),
  );
  assert.equal(action.inputs["upload-sarif"].default, "false");
  assert.equal(action.inputs["fail-on-findings"].default, "false");
  assert.equal(action.inputs["sarif-category"].default, "cleanser");
  assert.equal(action.inputs["publish-pr-comment"].default, "false");
  assert.equal(
    action.outputs["has-findings"].value,
    "${{ steps.sarif.outputs.has-findings }}",
  );

  const sarif = action.runs.steps[4];
  assert.equal(sarif.id, "sarif");
  assert.ok(sarif.if.includes("upload-sarif"));
  assert.ok(sarif.if.includes("fail-on-findings"));
  assert.ok(sarif.run.includes("report --format=sarif"));
  assert.ok(sarif.run.includes("scripts/prepare-sarif.js"));
  assert.ok(sarif.run.includes("mktemp"));

  const prReport = action.runs.steps[5];
  assert.equal(prReport.id, "pr-report");
  assert.equal(prReport.if, "inputs.publish-pr-comment == 'true'");
  assert.match(prReport.run, /git fetch --no-tags/);
  assert.match(prReport.run, /pr-report/);

  const upload = action.runs.steps[6];
  assert.equal(upload.uses, "github/codeql-action/upload-sarif@v4");
  assert.equal(upload.if, "inputs.upload-sarif == 'true'");
  assert.ok(upload.with.category.includes("sarif-category"));

  const publish = action.runs.steps[7];
  assert.equal(publish.uses, "actions/github-script@v8");
  assert.equal(publish.if, "inputs.publish-pr-comment == 'true'");
  assert.equal(publish.with["github-token"], "${{ github.token }}");
  assert.match(publish.with.script, /pr-comment\.cjs/);

  assert.equal(action.inputs["publish-issue"].default, "false");
  const issue = action.runs.steps[8];
  assert.match(issue.if, /publish-issue.*push.*default_branch/);
  assert.match(issue.with.script, /syncFindingIssue/);
  const fail = action.runs.steps[9];
  assert.ok(fail.if.includes("fail-on-findings"));
  assert.ok(fail.run.includes("exit 1"));
});

test("finding issues are opt-in, bot-owned, idempotent and aggregate only", async () => {
  const { syncFindingIssue } = await import("../scripts/finding-issue.cjs");
  const entries = [
    {
      number: 1,
      user: { login: "user" },
      body: "<!-- cleanser-findings-v1 -->\n",
    },
  ];
  const writes = [];
  const github = {
    paginate: async () => entries,
    rest: {
      issues: {
        listForRepo() {},
        async create(request) {
          writes.push(request);
          entries.push({
            ...request,
            number: 2,
            user: { login: "github-actions[bot]" },
          });
        },
        async update(request) {
          writes.push(request);
          Object.assign(entries[1], request);
        },
      },
    },
  };
  const results = [{ level: "warning", message: { text: "private-data" } }];
  const sync = () =>
    syncFindingIssue({
      github,
      owner: "o",
      repo: "r",
      report: { version: "2.1.0", runs: [{ results }] },
    });
  assert.equal(await sync(), "created");
  assert.equal(await sync(), "unchanged");
  results.push({ level: "error" });
  assert.equal(await sync(), "updated");
  results.length = 0;
  assert.equal(await sync(), "closed");
  assert.equal(writes[2].issue_number, 2);
  assert.equal(writes.length, 3);
  assert.doesNotMatch(JSON.stringify(writes), /private-data/);
  results.push({ level: "bad" });
  await assert.rejects(sync(), /severity/);
});

test("action validates package roots and only enables caching and verification on request", async (t) => {
  const { validateActionProject } =
    await import("../scripts/validate-action-project.js");
  const action = parse(
    await fs.readFile(path.join(root, "action.yml"), "utf8"),
  );
  for (const key of ["cache-npm", "verify-formatting"])
    assert.equal(action.inputs[key].default, "false");
  const [cachePath, setup, install, check] = action.runs.steps;
  assert.match(setup.with.cache, /inputs.cache-npm/);
  assert.equal(setup.with["package-manager-cache"], false);
  assert.equal(cachePath.id, "npm-lock");
  assert.equal(cachePath.if, "inputs.cache-npm == 'true'");
  assert.equal(cachePath["working-directory"], "${{ github.action_path }}");
  assert.equal(cachePath.shell, "bash");
  assert.equal(
    setup.with["cache-dependency-path"],
    "${{ steps.npm-lock.outputs.path }}",
  );
  assert.ok(
    install.run.indexOf("validate-action-project") <
      install.run.indexOf("npm ci"),
  );
  assert.match(install.run, /--ignore-scripts/);
  assert.match(check.run, /CLEANSER_VERIFY.*true[\s\S]*verify/);
  const project = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-action-"));
  t.after(() => fs.rm(project, { recursive: true, force: true }));
  await fs.mkdir(path.join(project, "packages", "ui"), { recursive: true });
  assert.equal(validateActionProject(project, "."), await fs.realpath(project));
  assert.equal(
    validateActionProject(project, "packages/ui"),
    path.join(await fs.realpath(project), "packages", "ui"),
  );
  for (const bad of [
    "../other",
    "/app",
    "C:/other",
    "packages/../other",
    "bad\npath",
    "",
  ])
    assert.throws(() => validateActionProject(project, bad));
  await fs.symlink(
    path.dirname(project),
    path.join(project, "escape"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => validateActionProject(project, "escape"), /symbolic/);
});

test("issue sync reports permissions, throttling and ambiguous writes without leaking response text or retrying", async () => {
  const { syncFindingIssue } = await import("../scripts/finding-issue.cjs");
  for (const [status, headers, pattern] of [
    [403, {}, /issues: write/],
    [403, { "x-ratelimit-remaining": "0" }, /rate limit/],
    [429, { "retry-after": "20" }, /20 seconds/],
    [503, {}, /synchronization failed/],
  ]) {
    let calls = 0;
    const github = {
      paginate: async () => [],
      rest: {
        issues: {
          listForRepo() {},
          async create() {
            calls++;
            throw Object.assign(new Error("private-data"), {
              status,
              response: { headers },
            });
          },
        },
      },
    };
    await assert.rejects(
      syncFindingIssue({
        github,
        owner: "org",
        repo: "repo",
        report: { version: "2.1.0", runs: [{ results: [{ level: "error" }] }] },
      }),
      (error) =>
        pattern.test(error.message) && !error.message.includes("private-data"),
    );
    assert.equal(calls, 1);
  }
});
