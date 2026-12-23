import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspectLanguage } from "../src/polyglot.js";
import { inspectScript } from "../src/script-analysis.js";
import { formatSource, compareAstEquivalence } from "../src/cleaner.js";
import { analyzeProject } from "../src/analyzer.js";
import { DEFAULT_CONFIG } from "../src/config.js";

const typed = [
  [
    "java",
    "class A { boolean f(){ boolean x=1; return 2; } }",
    "class A { boolean f(){ boolean x=true; return false; } }",
  ],
  [
    "cs",
    "class A {\nbool F() {\nbool x=1;\nreturn 2;\n}\n}\n",
    "class A { bool F() { bool x=true; return false; } }",
  ],
  [
    "kt",
    "fun f(): Boolean {\nval x: Boolean=1\nreturn 2\n}\n",
    "fun f(): Boolean { val x: Boolean=true; return false }",
  ],
  [
    "py",
    "x: bool=1\ndef f() -> bool:\n  return 2\n",
    "x: bool=True\ndef f() -> bool:\n  return False\n",
  ],
  [
    "php",
    "<?php function f(): bool { return 2; }",
    "<?php function f(): bool { return true; }",
  ],
];
for (const [ext, invalid, valid] of typed) {
  test(ext + " reviews explicit primitive literals only", async () => {
    const findings = (await inspectLanguage(invalid, "a." + ext)).findings;
    assert.ok(
      findings.some((f) => f.ruleId === "incompatible-literal"),
      JSON.stringify(findings),
    );
    assert.ok(
      !(await inspectLanguage(valid, "a." + ext)).findings.some(
        (f) => f.ruleId === "incompatible-literal",
      ),
    );
    assert.ok(
      findings
        .filter((f) => f.ruleId === "incompatible-literal")
        .every((f) => f.end > f.start && f.line > 0),
    );
  });
}
for (const [ext, source, expected] of [
  [
    "cs",
    "class A {\nbool F() {\nbool x=true;\nreturn x;\n}\n}\n",
    "bool x = true;",
  ],
  ["kt", "fun f(): Int {\nval x: Int=1+2\nreturn x\n}\n", "val x: Int = 1 + 2"],
  ["py", "def f():\n  x=1+2\n  return x\n", "x = 1 + 2"],
  ["rb", "def f\n x=1+2\nend\n", "x = 1 + 2"],
  ["lua", "local x=1+2\n", "1 + 2"],
  ["java", "class A { int f(){return 1+2;} }", "1 + 2"],
  ["php", "<?php function f(){return 1+2;}", "1 + 2"],
]) {
  test(ext + " formatting is guarded and idempotent", async () => {
    const formatted = await formatSource(source, "a." + ext, DEFAULT_CONFIG);
    assert.ok(formatted.includes(expected), formatted);
    assert.equal(
      await formatSource(formatted, "a." + ext, DEFAULT_CONFIG),
      formatted,
    );
    assert.equal(
      (
        await compareAstEquivalence(
          source,
          formatted,
          "a." + ext,
          DEFAULT_CONFIG,
        )
      ).equivalent,
      true,
    );
    assert.equal(
      (
        await compareAstEquivalence(
          source,
          formatted.replace("1 + 2", "1 + 3").replace("true", "false"),
          "a." + ext,
          DEFAULT_CONFIG,
        )
      ).equivalent,
      false,
    );
  });
}
test("SQL reviews writes and wildcards, rejects malformed input", async () => {
  const findings = await inspectScript(
    "DELETE FROM users; UPDATE users SET x=1; SELECT * FROM users;",
    "a.sql",
  );
  assert.equal(
    findings.filter((f) => f.ruleId === "sql-unbounded-write").length,
    2,
  );
  assert.ok(findings.some((f) => f.ruleId === "sql-wildcard"));
  assert.deepEqual(
    await inspectScript("DELETE FROM users WHERE id=1;", "a.sql"),
    [],
  );
  assert.ok(
    (await inspectScript("SELECT FROM (", "a.sql")).some(
      (f) => f.ruleId === "syntax-error",
    ),
  );
});
test("shell validates dialects and reviews actual eval commands", async () => {
  for (const ext of ["sh", "bash", "zsh", "ksh", "bats"])
    assert.deepEqual(await inspectScript("echo hello\n", "a." + ext), []);
  assert.ok(
    (await inspectScript("if then", "a.sh")).some(
      (f) => f.ruleId === "syntax-error",
    ),
  );
  assert.ok(
    (await inspectScript('eval "$x"\necho eval\n', "a.sh")).filter(
      (f) => f.ruleId === "dynamic-code-review",
    ).length === 1,
  );
});
test("PowerShell reviews commands and literal conditions without matching strings", async () => {
  for (const ext of ["ps1", "psm1", "psd1"]) {
    const findings = await inspectScript(
      'if ($true) { Invoke-Expression $x }\nWrite-Output "Invoke-Expression"\n',
      "a." + ext,
    );
    assert.equal(
      findings.filter((f) => f.ruleId === "dynamic-code-review").length,
      1,
    );
    assert.ok(findings.some((f) => f.ruleId === "constant-condition"));
  }
});
test("script findings honor project rules and unsaved text", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-language-groups-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "query.sql");
  await fs.writeFile(file, "SELECT id FROM users;");
  const overrides = new Map([[file, "DELETE FROM users;"]]);
  assert.ok(
    (
      await analyzeProject({
        root,
        config: DEFAULT_CONFIG,
        sourceOverrides: overrides,
      })
    ).some((f) => f.ruleId === "sql-unbounded-write"),
  );
  const config = structuredClone(DEFAULT_CONFIG);
  config.analysis.rules["sql-unbounded-write"] = "off";
  assert.ok(
    !(await analyzeProject({ root, config, sourceOverrides: overrides })).some(
      (f) => f.ruleId === "sql-unbounded-write",
    ),
  );
  assert.equal(await fs.readFile(file, "utf8"), "SELECT id FROM users;");
});

test("dynamic code review uses parsed calls rather than string matches", async () => {
  for (const [ext, source] of [
    ["py", 'eval(x)\nprint("eval")'],
    ["rb", 'eval(x)\nputs "eval"'],
    ["php", '<?php eval($x); echo "eval";'],
    ["lua", 'load(x)\nprint("load")'],
  ]) {
    const findings = (await inspectLanguage(source, "a." + ext)).findings;
    assert.equal(
      findings.filter((f) => f.ruleId === "dynamic-code-review").length,
      1,
      ext,
    );
  }
});

test("SQL, shell and PowerShell formatting is stable and verifies changes", async () => {
  for (const [ext, source, before, after] of [
    ["sql", "select id from users where id=1;", "id = 1", "id = 2"],
    ["sh", "if true;then echo hi;fi\n", "echo hi", "echo bye"],
    ["ps1", 'if ($true){Write-Output "hi"}\n', '"hi"', '"bye"'],
  ]) {
    const file = "a." + ext;
    const formatted = await formatSource(source, file, DEFAULT_CONFIG);
    assert.ok(formatted.includes(before));
    assert.equal(
      await formatSource(formatted, file, DEFAULT_CONFIG),
      formatted,
    );
    assert.equal(
      (await compareAstEquivalence(source, formatted, file, DEFAULT_CONFIG))
        .equivalent,
      true,
    );
    assert.equal(
      (
        await compareAstEquivalence(
          source,
          formatted.replace(before, after),
          file,
          DEFAULT_CONFIG,
        )
      ).equivalent,
      false,
    );
  }
});
