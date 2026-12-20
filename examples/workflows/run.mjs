import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { createCiConfig } from "../../src/ci.js";
import { cleanProject, resolveFileConfig } from "../../src/cleaner.js";
import { loadConfig } from "../../src/config.js";
import { restoreBackup } from "../../src/history.js";
import { previewProjectSafeFixes } from "../../src/refactor.js";

const project = fileURLToPath(new URL("../workspace/", import.meta.url));
const order = "packages/orders/total.ts";
const web = "packages/web/Receipt.vue";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-receipt-"));
const read = (file) => fs.readFile(path.join(root, file), "utf8");

try {
  // Copy only the known inputs. Never format or restore the checkout.
  for (const file of [
    ".cleanser.clns",
    "package.json",
    "packages/orders/package.json",
    "packages/web/package.json",
    order,
    web,
  ]) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(project, file), target);
  }
  const config = await loadConfig(root);
  assert.equal(
    resolveFileConfig(config, order).analysis.rules["unused-variable"],
    "error",
  );
  const preview = await previewProjectSafeFixes({ root, config });
  assert.equal(preview.summary.fixCount, 1);
  const denied = await previewProjectSafeFixes({
    root,
    config: {
      ...config,
      rule_approvals: {
        ...config.rule_approvals,
        "object-shorthand": "DECLINE",
      },
    },
  });
  assert.equal(denied.summary.fixCount, 0);
  console.log("Rule approvals verified");

  const dirtyOrder = (await read(order)).replace("total =", "total=");
  const dirtyWeb = (await read(web)).replace("total } =", "total }=");
  assert.ok(dirtyOrder.includes("total=") && dirtyWeb.includes("total }="));
  await fs.writeFile(path.join(root, order), dirtyOrder);
  await fs.writeFile(path.join(root, web), dirtyWeb);
  await cleanProject({
    root,
    config,
    automatic: true,
    changedFiles: [order, web],
    refreshConfig: () => loadConfig(root),
  });
  assert.notEqual(await read(order), dirtyOrder);
  assert.equal(await read(web), dirtyWeb);
  await restoreBackup({ root, filePath: order });
  assert.equal(await read(order), dirtyOrder);
  console.log("File approvals and backup restore verified");

  const workflow = YAML.parse(
    await fs.readFile(new URL("./github.yml", import.meta.url), "utf8"),
  );
  assert.deepEqual(workflow.permissions, { contents: "read" });
  const action = workflow.jobs.format.steps.at(-1);
  assert.equal(action.uses, "./");
  assert.deepEqual(action.with, {
    "project-directory": "examples/workspace",
    "verify-formatting": "true",
  });
  for (const provider of ["gitlab", "bitbucket"]) {
    const { filePath } = await createCiConfig({ root, provider });
    const pipeline = YAML.parse(await read(filePath));
    const commands =
      provider === "gitlab"
        ? pipeline["cleanser-test"].script
        : pipeline.pipelines.default[0].step.script;
    assert.deepEqual(commands, ["npm ci", "npm test", "npm run check"]);
  }
  console.log("GitHub, GitLab and Bitbucket configurations verified locally");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
