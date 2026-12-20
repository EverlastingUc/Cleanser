import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { cleanProject, writeAtomically } from "../src/cleaner.js";
import {
  previewProjectSafeFixes,
  applyProjectSafeFixes,
} from "../src/refactor.js";
import { listCleanupHistory } from "../src/cleanup-history.js";
import { verifyHistory, replayRun } from "../src/run-recovery.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
async function make(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-history-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const policy = path.join(root, ".cleanser.clns");
  await fs.writeFile(policy, "cleanser:\n  version: 1\n");
  return { root, policy };
}
test("rule approvals merge, block unlisted edits, and reject revoked or invalid policies", async (t) => {
  const { root, policy } = await make(t);
  const file = path.join(root, "a.ts");
  const source = "const item = 1;\nexport const value = { item: item };\n";
  await fs.writeFile(file, source);
  await fs.writeFile(
    path.join(root, "base.yml"),
    "cleanser:\n  rule_approvals:\n    object-shorthand: APPROVE\n",
  );
  await fs.writeFile(policy, "cleanser:\n  extends: base.yml\n");
  const config = await loadConfig(root);
  const plan = await previewProjectSafeFixes({ root, config });
  assert.equal(plan.summary.fixCount, 1);
  for (const raw of [
    "  rule_approvals: {}",
    "  extends: base.yml\n  rule_approvals:\n    object-shorthand: DECLINE",
  ]) {
    await fs.writeFile(policy, "cleanser:\n" + raw + "\n");
    assert.equal(
      (await previewProjectSafeFixes({ root, config: await loadConfig(root) }))
        .summary.fixCount,
      0,
    );
    await assert.rejects(
      applyProjectSafeFixes({ root, config, plan, confirmed: true }),
      /policy/,
    );
    assert.equal(await fs.readFile(file, "utf8"), source);
  }
  for (const rule of ["bad-rule: APPROVE", "object-shorthand: YES"]) {
    await fs.writeFile(
      policy,
      "cleanser:\n  rule_approvals:\n    " + rule + "\n",
    );
    await assert.rejects(loadConfig(root), /rule approval/);
  }
});
test("verified run undo and redo protect newer content, roll back failures and reject tampering", async (t) => {
  const { root } = await make(t);
  const files = ["a.js", "b.js"].map((name) => path.join(root, name));
  for (const file of files) await fs.writeFile(file, "const x=1");
  await cleanProject({ root, config: await loadConfig(root) });
  const [run] = await listCleanupHistory({ root });
  const args = { root, runId: run.id, direction: "undo", confirmed: true };
  const formatted = await fs.readFile(files[0], "utf8");
  const exec = (...args) =>
    promisify(execFile)(process.execPath, [cli, ...args], { cwd: root });
  assert.deepEqual(JSON.parse((await exec("history", "--verify")).stdout), {
    runs: 1,
    files: 2,
    snapshots: 4,
  });
  await assert.rejects(exec("undo", "--run=" + run.id));
  let writes = 0;
  await assert.rejects(
    replayRun({
      ...args,
      write: (...params) => {
        if (++writes === 2) throw new Error("disk failure");
        return writeAtomically(...params);
      },
    }),
    /rolled back/,
  );
  assert.equal(await fs.readFile(files[0], "utf8"), formatted);
  await exec("undo", "--run=" + run.id, "--yes");
  assert.equal(await fs.readFile(files[0], "utf8"), "const x=1");
  await exec("redo", "--run=" + run.id, "--yes");
  assert.equal(await fs.readFile(files[0], "utf8"), formatted);
  await fs.writeFile(files[1], "new content");
  await assert.rejects(replayRun(args), /changed/);
  assert.equal(await fs.readFile(files[0], "utf8"), formatted);
  await fs.writeFile(
    path.join(root, ".cleanser-history", run.id, "original", "a.js"),
    "tampered",
  );
  await assert.rejects(verifyHistory({ root }), /checksum/);
});
test("score history stores aggregate deltas on request, protects previous data and excludes itself", async (t) => {
  const { qualityTrends } = await import("../src/trends.js");
  const { root } = await make(t);
  const config = await loadConfig(root);
  const source = path.join(root, "x.js"),
    history = path.join(root, ".cleanser-history", "quality-v1.json");
  await fs.writeFile(source, "export const privateName=1");
  const initial = await qualityTrends({ root, config });
  assert.equal(initial.delta, null);
  await assert.rejects(fs.access(history));
  await qualityTrends({ root, config, record: true });
  const saved = await fs.readFile(history, "utf8");
  assert.doesNotMatch(saved, /privateName|x\.js/);
  await fs.writeFile(source, "export const privateName = 1;\n");
  const now = await qualityTrends({ root, config });
  assert.equal(now.delta.filesNeedingFormatting, -1);
  assert.equal(now.delta.filesScanned, 0);
  assert.equal(await fs.readFile(history, "utf8"), saved);
  await fs.writeFile(history, "{}");
  await assert.rejects(
    qualityTrends({ root, config, record: true }),
    /Invalid/,
  );
  assert.equal(await fs.readFile(history, "utf8"), "{}");
});

test("per-rule approval defaults to legacy only when no policy is configured", async () => {
  const { allowsRuleFix } = await import("../src/approval-policy.js");
  assert.equal(allowsRuleFix({}, "object-shorthand"), true);
  assert.equal(
    allowsRuleFix({ rule_approvals: {} }, "object-shorthand"),
    false,
  );
  const config = {
    rule_approvals: {
      "object-shorthand": "APPROVE",
      "unused-variable": "DECLINE",
    },
  };
  assert.equal(allowsRuleFix(config, "object-shorthand"), true);
  assert.equal(allowsRuleFix(config, "unused-variable"), false);
  assert.equal(allowsRuleFix(config, "prefer-const"), false);
});
