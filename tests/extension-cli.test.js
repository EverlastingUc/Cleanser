import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import {
  managePacks,
  pluginFindings,
  previewAdapter,
} from "../src/extensions.js";
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
async function project(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-extension-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  version: 1\n",
  );
  return root;
}
test("local rule packs support version selection, inheritance, and exclusive install", async (t) => {
  const root = await project(t);
  for (const pack of await managePacks(["list"], root)) {
    const key = pack.name + "@" + pack.version;
    assert.deepEqual(await managePacks(["show", key], root), pack);
    const { file } = await managePacks(["install", key], root);
    await fs.writeFile(
      path.join(root, ".cleanser.clns"),
      "cleanser:\n  extends: " + file + "\n",
    );
    const config = await loadConfig(root);
    for (const [id, severity] of Object.entries(pack.rules))
      assert.equal(config.analysis.rules[id], severity);
    await assert.rejects(managePacks(["install", key], root), /EEXIST/);
  }
  await assert.rejects(managePacks(["install", "../bad"], root));
});
test("analyze executes only explicit trusted plugins and streams one record per line", async (t) => {
  const root = await project(t);
  const run = (...args) =>
    promisify(execFile)(
      process.execPath,
      [cli, "analyze", "--format=ndjson", ...args],
      { cwd: root },
    );
  await fs.writeFile(path.join(root, "source.js"), "export const a = 1;");
  await fs.writeFile(
    path.join(root, "plugin.mjs"),
    'export default {name:"sample",rules:[{id:"note",description:"demo",severity:"info",check:(_,ctx)=>ctx.filePath==="source.js"?[{message:"found"}]:[]}]}',
  );
  assert.doesNotMatch((await run()).stdout, /custom\/sample/);
  const rows = (await run("--trust-plugin=plugin.mjs")).stdout
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.equal(rows.filter((f) => f.ruleId === "custom/sample/note").length, 1);
  const config = await loadConfig(root);
  await assert.rejects(
    pluginFindings(root, config, "../plugin.mjs"),
    /trusted/,
  );
  await fs.writeFile(
    path.join(root, "bad.mjs"),
    'export default {name:"sample",dependencies:["missing"],rules:[{id:"x",description:"test",check:()=>[]}]}',
  );
  await assert.rejects(pluginFindings(root, config, "bad.mjs"), /manifest/);
});
test("custom adapter CLI previews verified edits without writing", async (t) => {
  const root = await project(t);
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    'cleanser:\n  files:\n    include: ["**/*.kv"]\n',
  );
  await fs.writeFile(path.join(root, "source.kv"), "a=1   ");
  for (const ok of [true, false]) {
    const name = "adapter-" + ok + ".mjs";
    await fs.writeFile(
      path.join(root, name),
      'export default {id:"kv",extensions:[".kv"],format:s=>s.trimEnd(),verify:()=>' +
        ok +
        "}",
    );
    if (ok)
      assert.equal(
        (await previewAdapter(root, "source.kv", name)).changed,
        true,
      );
    else
      await assert.rejects(
        previewAdapter(root, "source.kv", name),
        /equivalence/,
      );
  }
  assert.equal(
    await fs.readFile(path.join(root, "source.kv"), "utf8"),
    "a=1   ",
  );
});
