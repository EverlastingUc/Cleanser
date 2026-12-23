import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DEFAULT_CONFIG as config } from "../src/config.js";
import {
  formatSource,
  compareAstEquivalence,
  cleanProject,
} from "../src/cleaner.js";
import { analyzeProject } from "../src/analyzer.js";
import { inspectLanguage } from "../src/polyglot.js";
import { compareLanguageCompilerOutput } from "../src/compiler-compare.js";
import { verifyDeterministicFormatting } from "../src/verification.js";

const cases = [
  [
    "C",
    "c",
    "int f(int n){",
    "int x=n+2;",
    "return x;",
    'int bad="text";',
    'return "bad";',
    "return missing;",
  ],
  [
    "C++",
    "cpp",
    "int f(int n){",
    "int x=n+2;",
    "return x;",
    'int bad="text";',
    'return "bad";',
    "return missing;",
  ],
  [
    "Rust",
    "rs",
    "pub fn f(n:i32)->i32 {",
    "let x=n+2;",
    "return x;",
    "let bad:bool=1;",
    "return false;",
    "return missing;",
  ],
  [
    "Go",
    "go",
    "package p\nfunc F(n int) int {",
    "x:=n+2",
    "return x",
    "var bad bool = 1",
    "return false",
    "return missing",
  ],
];
for (const [name, ext, head, assignment, ret, bad, wrong, missing] of cases) {
  const file = "sample." + ext;
  const source = [head, assignment, ret, "}", ""].join("\n");
  test(
    name +
      " formats blocks, verifies tokens and checks primitive declarations and returns",
    async () => {
      const formatted = await formatSource(source, file, config);
      assert.ok(
        formatted.includes(
          "\n  " +
            assignment.replace(/(:?=)/, " $1 ").replace("+", " + ") +
            "\n  " +
            ret,
        ),
        formatted,
      );
      assert.equal(await formatSource(formatted, file, config), formatted);
      assert.equal(
        (await compareAstEquivalence(source, formatted, file, config))
          .equivalent,
        true,
      );
      assert.equal(
        (
          await compareAstEquivalence(
            source,
            formatted.replace("+ 2", "+ 3"),
            file,
            config,
          )
        ).equivalent,
        false,
      );
      const windows = await formatSource(
        source.replaceAll("\n", "\r\n"),
        file,
        { ...config, formatting: { ...config.formatting, indentation: 4 } },
      );
      assert.ok(windows.includes("\r\n    " + ret + "\r\n}"));
      const issues = (
        await inspectLanguage([head, bad, wrong, "}"].join("\n"), file)
      ).findings.filter((f) => f.ruleId === "incompatible-literal");
      assert.deepEqual(
        issues.map((f) => f.line),
        [head.split("\n").length + 1, head.split("\n").length + 2],
      );
      assert.ok(
        issues.every(
          (f) => f.filePath === file && f.column > 1 && f.end > f.start,
        ),
      );
      assert.ok(
        !(await inspectLanguage(source, file)).findings.some(
          (f) => f.ruleId === "incompatible-literal",
        ),
      );
      await assert.rejects(
        formatSource(source + " ) )", file, config),
        /invalid/,
      );
    },
  );
  test(
    name + " reports compiler failure separately from changed output",
    async (t) => {
      const invalid = head + "\n" + missing + "\n}\n";
      const result = await compareLanguageCompilerOutput(
        invalid,
        invalid,
        file,
      );
      if (result.status === "unavailable") {
        assert.ok(
          !process.env.CLEANSER_REQUIRED_COMPILERS?.split(",").includes(name),
        );
        return t.skip(result.difference);
      }
      assert.equal(result.status, "error", JSON.stringify(result));
      assert.equal(result.phase, "original");
      assert.match(result.difference, /missing/i);
      assert.equal(
        (await compareLanguageCompilerOutput(source, source, file)).status,
        "equivalent",
      );
    },
  );
}

test("protects directives, macros, raw strings, comments and pointer declarations", async () => {
  for (const [file, source, expected = source] of [
    ["a.c", "#define STR(x) #x\nint f(){\nint x=1;\nreturn x;\n}\n"],
    ["a.cpp", 'const char *p=R"raw(a   \nb  )raw";\n'],
    [
      "a.rs",
      'fn f(){\nprintln!("a=b   ");\n}\n',
      'fn f() {\nprintln!("a=b   ");\n}\n',
    ],
    ["a.go", "package p\nvar s=`a  \nb   `\n"],
    ["a.c", "int *p; // keep   \n"],
  ])
    assert.equal(await formatSource(source, file, config), expected, file);
  assert.ok(
    !(await inspectLanguage('const char *s="hello";', "a.c")).findings.some(
      (f) => f.ruleId === "incompatible-literal",
    ),
  );
});

test("project analysis, policies and verification use the same systems paths", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-systems-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "a.c"),
    "int f(){\nint x=1+2;\nreturn missing;\n}\n",
  );
  await fs.writeFile(path.join(root, "b.rs"), "fn f(){\nlet x:bool=2;\n}\n");
  const report = await verifyDeterministicFormatting({
    root,
    config,
    compilerOutput: true,
  });
  const c = report.files.find((f) => f.filePath === "a.c");
  if (c.status !== "compiler-unavailable") {
    assert.equal(c.status, "error");
    assert.equal(c.compilerDiagnostic?.line, 3, JSON.stringify(c));
    assert.equal(c.compilerDiagnostic.filePath, "a.c");
  }
  const rule = "incompatible-literal";
  assert.ok(
    (await analyzeProject({ root, config })).some(
      (f) => f.ruleId === rule && f.filePath === "b.rs",
    ),
  );
  assert.ok(
    !(
      await analyzeProject({
        root,
        config: {
          ...config,
          analysis: { ...config.analysis, rules: { [rule]: "off" } },
        },
      })
    ).some((f) => f.ruleId === rule),
  );
  await cleanProject({
    root,
    automatic: true,
    config: { ...config, approvals: { "a.c": "APPROVE", "b.rs": "DECLINE" } },
  });
  assert.match(
    await fs.readFile(path.join(root, "a.c"), "utf8"),
    /  int x = 1 \+ 2;/,
  );
  assert.equal(
    await fs.readFile(path.join(root, "b.rs"), "utf8"),
    "fn f(){\nlet x:bool=2;\n}\n",
  );
});

test("nested blocks and parameter lists remain stable on a second pass", async () => {
  const source =
    "int add(int x,int y){\nif(x>0){\nreturn x+y;\n}\nreturn y;\n}\n";
  const expected =
    "int add(int x, int y) {\n  if(x > 0) {\n    return x + y;\n  }\n  return y;\n}\n";
  for (const file of [
    "sample.c",
    "sample.cpp",
    "sample.cc",
    "sample.cxx",
    "sample.hpp",
  ]) {
    assert.equal(await formatSource(source, file, config), expected);
    assert.equal(await formatSource(expected, file, config), expected);
  }
});
