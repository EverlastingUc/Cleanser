import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import {
  inspectLanguage,
  grammars,
  cleanupExtensions,
} from "../src/polyglot.js";
import { DEFAULT_CONFIG as config } from "../src/config.js";
import { analyzeProject } from "../src/analyzer.js";
import {
  formatSource,
  compareAstEquivalence,
  cleanProject,
} from "../src/cleaner.js";
export const samples = {
  python: "def a():\n    if True:\n        return 1\n        print(2)\n",
  c: "int a(){if(1){return 0;}}",
  cpp: "int a(){if(true){return 0;}}",
  rust: "fn a(){if true {return;}}",
  c_sharp: "class A {void M(){if(true){return;}}}",
  go: "package main\nfunc a(){if true {return}}\n",
  ruby: "def a\n if true\n return\n end\nend\n",
  swift: "func a(){if true {return}}\n",
  kotlin: "fun a(){if(true){return}}\n",
  dart: "void a(){if(true){return;}}",
  lua: "function a() if true then return end end",
  java: "class A {void a(){if(true){return;}}}",
  php: "<?php function a(){if(true){return;}}",
};
// These fixtures also contain public declarations without documentation.
const documentedFixtureRules = new Set([
  "python",
  "c",
  "cpp",
  "kotlin",
  "dart",
  "lua",
  "php",
]);
function expectedFixtureRules(language) {
  return [
    "constant-condition",
    ...(documentedFixtureRules.has(language)
      ? ["missing-function-documentation"]
      : []),
  ].sort();
}
test("concurrent cold grammar requests keep the right language for each source", async () => {
  const entries = Object.entries(samples);
  const results = await Promise.all(
    [...entries, ...entries].map(async ([name, source]) => {
      const ext = Object.keys(grammars).find((key) => grammars[key] === name);
      const result = await inspectLanguage(source, "sample" + ext, {
        cleanup: true,
      });
      assert.equal(result.language, name);
      assert.equal(result.formatted, source);
      assert.deepEqual(
        result.findings.map((f) => f.ruleId).sort(),
        expectedFixtureRules(name),
      );
      return result;
    }),
  );
  assert.deepEqual(
    results.slice(0, entries.length),
    results.slice(entries.length),
  );
});

for (const [name, source] of Object.entries(samples)) {
  test(
    name + " grammar recognizes declarations and literal branches",
    async () => {
      const ext = Object.keys(grammars).find((ext) => grammars[ext] === name);
      const file = "example" + ext;
      const result = await inspectLanguage(source, file);
      assert.deepEqual(
        result.findings.map((f) => f.ruleId).sort(),
        expectedFixtureRules(name),
      );
      assert.ok(
        result.symbols.some((s) => ["a", "M"].includes(s.name)),
        JSON.stringify(result.symbols),
      );
      const invalid = await inspectLanguage(source + "\n ) ) )", file);
      assert.ok(invalid.findings.some((f) => f.ruleId === "syntax-error"));
      if (!cleanupExtensions.includes(ext)) return;
      const dirty = source.replace(/\n?$/, "   \n");
      const formatted = await formatSource(dirty, file, config);
      assert.equal(formatted, source.trimEnd() + "\n");
      assert.equal(await formatSource(formatted, file, config), formatted);
      assert.equal(
        (await compareAstEquivalence(dirty, formatted, file, config))
          .equivalent,
        true,
      );
      assert.equal(
        (
          await compareAstEquivalence(
            dirty,
            formatted + "// changed",
            file,
            config,
          )
        ).equivalent,
        false,
      );
    },
  );
}
test("polyglot analysis respects project decisions, filters and literal whitespace", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-poly-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source =
    'message = """keep   \ntext   \n"""\nif True:   \n    pass   \n';
  await fs.writeFile(path.join(root, "a.py"), source);
  await fs.writeFile(path.join(root, "b.rs"), samples.rust);
  const findings = await analyzeProject({
    root,
    config,
    changedFiles: ["a.py"],
  });
  assert.deepEqual(
    findings.map((f) => [f.filePath, f.line]),
    [["a.py", 4]],
  );
  const results = await cleanProject({
    root,
    automatic: true,
    config: { ...config, approvals: { "a.py": "APPROVE" } },
  });
  assert.deepEqual(
    results.map((r) => r.status),
    ["cleaned", "skipped"],
  );
  assert.equal(
    await fs.readFile(path.join(root, "a.py"), "utf8"),
    source.replace("True:   ", "True:").replace("pass   ", "pass"),
  );
});
test("oversized parser inputs produce a scoped diagnostic and cannot be formatted", async () => {
  const source = " ".repeat(2 * 1024 * 1024 + 1);
  assert.equal(
    (await inspectLanguage(source, "a.py")).findings[0].ruleId,
    "analysis-limit",
  );
  await assert.rejects(formatSource(source, "a.py", config), /limit/);
});
