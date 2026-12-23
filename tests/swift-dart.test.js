import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspectLanguage } from "../src/polyglot.js";
import {
  formatSource,
  compareAstEquivalence,
  cleanProject,
} from "../src/cleaner.js";
import { analyzeProject } from "../src/analyzer.js";
import { DEFAULT_CONFIG as config } from "../src/config.js";

for (const [ext, invalid, valid, layout, expected] of [
  [
    "swift",
    "func f() -> Bool {\nlet x: Bool=1\nreturn 2\n}\n",
    "func f() -> Bool { let x: Bool = true; return false }",
    "struct A {\nfunc f(_ n: Int) -> Int {\nlet x=n+2\nreturn x\n}\n}\n",
    "    let x = n + 2",
  ],
  [
    "dart",
    "bool f() {\nbool x=1;\nreturn 2;\n}\n",
    "bool f() { bool x = true; return false; }",
    "class A {\nint f(int n) {\nfinal x=n+2;\nreturn x;\n}\n}\n",
    "    final x = n + 2;",
  ],
]) {
  test(
    ext + " checks explicit literals, formats and verifies conservatively",
    async () => {
      const findings = (
        await inspectLanguage(invalid, "a." + ext)
      ).findings.filter((f) => f.ruleId === "incompatible-literal");
      assert.deepEqual(
        findings.map((f) => f.line),
        [2, 3],
      );
      assert.ok(
        !(await inspectLanguage(valid, "a." + ext)).findings.some(
          (f) => f.ruleId === "incompatible-literal",
        ),
      );
      const formatted = await formatSource(layout, "a." + ext, config);
      assert.ok(formatted.includes(expected), formatted);
      assert.equal(
        await formatSource(formatted, "a." + ext, config),
        formatted,
      );
      assert.equal(
        (await compareAstEquivalence(layout, formatted, "a." + ext, config))
          .equivalent,
        true,
      );
      assert.equal(
        (
          await compareAstEquivalence(
            layout,
            formatted.replace(" + 2", " + 3"),
            "a." + ext,
            config,
          )
        ).equivalent,
        false,
      );
      assert.ok(
        (await inspectLanguage(layout + "\n ) ) )", "a." + ext)).findings.some(
          (f) => f.ruleId === "syntax-error",
        ),
      );
    },
  );
}

test("Swift and Dart preserve literal contents and respect approvals and rule settings", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-swift-dart-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const swift = 'let message = """\n  keep  \n  text  \n  """\n';
  const dart = "void f() {\nint x=1+2;\n}\n";
  await fs.writeFile(path.join(root, "a.swift"), swift);
  await fs.writeFile(path.join(root, "b.dart"), dart);
  const out = await formatSource(swift, "a.swift", config);
  assert.ok(out.includes("keep  \n  text  "));
  const approved = {
    ...config,
    approvals: { "a.swift": "DECLINE", "b.dart": "APPROVE" },
  };
  await cleanProject({ root, config: approved, automatic: true });
  assert.equal(await fs.readFile(path.join(root, "a.swift"), "utf8"), swift);
  assert.match(
    await fs.readFile(path.join(root, "b.dart"), "utf8"),
    /int x = 1 \+ 2/,
  );
  await fs.writeFile(path.join(root, "b.dart"), "bool f() { return 1; }");
  const disabled = structuredClone(config);
  disabled.analysis.rules["incompatible-literal"] = "off";
  assert.ok(
    !(await analyzeProject({ root, config: disabled })).some(
      (f) => f.ruleId === "incompatible-literal",
    ),
  );
});
