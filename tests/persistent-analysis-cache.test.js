import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyzeProject, listRules } from "../src/analyzer.js";
import { loadConfig } from "../src/config.js";
import { ruleExamples } from "../src/rule-explanation.js";

test("every registered rule has an example pair", () => {
  for (const rule of listRules()) {
    const examples = ruleExamples(rule.id);
    assert.equal(examples?.length, 2, rule.id);
    assert.ok(
      examples.every((value) => typeof value === "string" && value.length),
      rule.id,
    );
  }
});

test("persistent cache reuses results and invalidates on content and config changes", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-cache-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.copyFile(
    new URL("../templates/cleanser.clns", import.meta.url),
    path.join(root, ".cleanser.clns"),
  );
  const file = path.join(root, "a.js");
  await fs.writeFile(file, 'const password = "verysecret123";\n');
  const config = await loadConfig(root);
  const first = await analyzeProject({ root, config, cache: true });
  assert.ok(first.some((finding) => finding.ruleId === "hardcoded-password"));
  const cacheFile = path.join(root, ".cleanser-cache", "analysis.json");
  const original = await fs.readFile(cacheFile, "utf8");
  const beforeHit = await fs.stat(cacheFile);
  const second = await analyzeProject({ root, config, cache: true });
  assert.equal((await fs.stat(cacheFile)).mtimeMs, beforeHit.mtimeMs);
  assert.deepEqual(second, first);
  assert.equal(await fs.readFile(cacheFile, "utf8"), original);
  await fs.writeFile(file, "console.log('safe');\n");
  const changed = await analyzeProject({ root, config, cache: true });
  assert.ok(
    !changed.some((finding) => finding.ruleId === "hardcoded-password"),
  );
  assert.notEqual(await fs.readFile(cacheFile, "utf8"), original);
  const previousKey = JSON.parse(await fs.readFile(cacheFile, "utf8")).key;
  await analyzeProject({
    root,
    config: { ...config, analysis: { ...config.analysis, preset: "strict" } },
    cache: true,
  });
  assert.notEqual(
    JSON.parse(await fs.readFile(cacheFile, "utf8")).key,
    previousKey,
  );
  await fs.writeFile(cacheFile, "{broken");
  assert.deepEqual(
    await analyzeProject({ root, config, cache: true }),
    changed,
  );
});
