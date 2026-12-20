import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getConfigValue, setConfigValue } from "../src/config-edit.js";
import { loadConfig } from "../src/config.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function project(t, json = false) {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-config-edit-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const name = json ? ".cleanser.json" : ".cleanser.clns";
  const source = json
    ? JSON.stringify({ cleanser: { version: 1 } }, null, 2) + "\n"
    : "# Keep this comment\ncleanser:\n  version: 1\n";
  await fs.writeFile(path.join(root, name), source);
  return { root, file: path.join(root, name), source };
}

test("config edits validate values and preserve YAML comments", async (t) => {
  const { root, file } = await project(t);
  await setConfigValue(root, "formatting.indentation", "4");
  assert.equal(await getConfigValue(root, "formatting.indentation"), 4);
  assert.match(await fs.readFile(file, "utf8"), /# Keep this comment/);
  await setConfigValue(root, "analysis.rules.unused-import", "off");
  assert.equal((await loadConfig(root)).analysis.rules["unused-import"], "off");
  assert.equal(
    await getConfigValue(root, "analysis.rules.near-duplicate-code"),
    "off",
  );
});

test("invalid edits and unknown paths leave the configuration unchanged", async (t) => {
  const { root, file, source } = await project(t);
  for (const [key, value] of [
    ["formatting.indentation", "99"],
    ["formatting.quote_style", "invalid"],
    ["analysis.rules.unknown-rule", "off"],
    ["__proto__.polluted", "yes"],
  ]) {
    await assert.rejects(setConfigValue(root, key, value));
    assert.equal(await fs.readFile(file, "utf8"), source);
  }
});

test("JSON configuration and CLI get/set support validated edits", async (t) => {
  const { root, file } = await project(t, true);
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "config", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  const updated = run("set", "formatting.quote_style", "single");
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(
    JSON.parse(await fs.readFile(file, "utf8")).cleanser.formatting.quote_style,
    "single",
  );
  const result = run("get", "formatting.quote_style");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), "single");
  assert.notEqual(run("set", "formatting.indentation", "0").status, 0);
});

test("config edits respect the project write lock", async (t) => {
  const { root, file, source } = await project(t);
  await fs.writeFile(
    path.join(root, ".cleanser.lock"),
    JSON.stringify({ pid: process.pid, startedAt: "test" }),
  );
  await assert.rejects(
    setConfigValue(root, "formatting.indentation", "4"),
    /write operation holds/,
  );
  assert.equal(await fs.readFile(file, "utf8"), source);
});

test("config edits handle typed settings and can re-enable a disabled project", async (t) => {
  const { root, file } = await project(t);
  await setConfigValue(root, "enabled", "false");
  assert.equal(await getConfigValue(root, "enabled"), false);
  await assert.rejects(loadConfig(root), /disabled/);
  await setConfigValue(root, "enabled", "true");
  await setConfigValue(root, "mode", "aggressive");
  await setConfigValue(root, "files.include", '["src/**/*.ts"]');
  await setConfigValue(root, "safety.maximum_changed_files", "5");
  const config = await loadConfig(root);
  assert.equal(config.mode, "aggressive");
  assert.deepEqual(config.files.include, ["src/**/*.ts"]);
  assert.equal(config.safety.maximum_changed_files, 5);
  const before = await fs.readFile(file, "utf8");
  await assert.rejects(setConfigValue(root, "files.include", "not-json"));
  await assert.rejects(
    setConfigValue(root, "safety.maximum_changed_files", "-1"),
  );
  await assert.rejects(
    setConfigValue(root, "safety.protected_paths", '["../secret"]'),
  );
  assert.equal(await fs.readFile(file, "utf8"), before);
});
