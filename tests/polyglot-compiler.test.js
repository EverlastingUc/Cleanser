import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compareLanguageCompilerOutput as compare } from "../src/compiler-compare.js";
import { listPolyglotCompilerAdapters } from "../src/polyglot-compiler.js";

const fixtures = [
  ["Python", "sample.py", "x=1\n", "x=2\n", "x = 1\n"],
  [
    "C",
    "sample.c",
    "int f(){return 1;}",
    "int f(){return 2;}",
    "int f() { return 1; }",
  ],
  [
    "C++",
    "sample.cpp",
    "int f(){return 1;}",
    "int f(){return 2;}",
    "int f() { return 1; }",
  ],
  ["Rust", "sample.rs", "pub fn value()->i32{1}", "pub fn value()->i32{2}"],
  [
    "Java",
    "Sample.java",
    "public class Sample { public int value(){return 1;} }",
    "public class Sample { public int value(){return 2;} }",
  ],
  [
    "C#",
    "Sample.cs",
    "public class Sample { public int Value(){return 1;} }",
    "public class Sample { public int Value(){return 2;} }",
  ],
  [
    "Go",
    "sample.go",
    "package p\nfunc Value() int { return 1 }\n",
    "package p\nfunc Value() int { return 2 }\n",
  ],
  [
    "PHP",
    "sample.php",
    "<?php function value(){return 1;}",
    "<?php function value(){return 2;}",
    "<?php\nfunction value() { return 1; }",
  ],
  ["Ruby", "sample.rb", "def value; 1; end\n", "def value; 2; end\n"],
  [
    "Swift",
    "sample.swift",
    "public func value() -> Int { 1 }",
    "public func value() -> Int { 2 }",
  ],
  ["Kotlin", "Sample.kt", "fun value(): Int = 1", "fun value(): Int = 2"],
  [
    "Dart",
    "sample.dart",
    "void main() { print(1); }",
    "void main() { print(2); }",
  ],
  ["Lua", "sample.lua", "return 1", "return 2", "return   1"],
  ["SQL", "sample.sql", "select 1", "select 2", "SELECT 1"],
  ["Shell", "sample.sh", "echo  hello\n", "echo goodbye\n", "echo hello\n"],
  [
    "PowerShell",
    "sample.ps1",
    "Write-Output 1\n",
    "Write-Output 2\n",
    "Write-Output   1\n",
  ],
  [
    "Svelte",
    "sample.svelte",
    "<script>let x=1;</script><p>{x}</p>",
    "<script>let x=2;</script><p>{x}</p>",
    "<script>let x = 1;</script><p>{x}</p>",
  ],
  [
    "Astro",
    "sample.astro",
    "---\nconst x=1;\n---\n<p>{x}</p>",
    "---\nconst x=2;\n---\n<p>{x}</p>",
    "---\nconst x = 1;\n---\n<p>{x}</p>",
  ],
];

test("registers all 18 requested language families", () => {
  const adapters = listPolyglotCompilerAdapters();
  assert.equal(adapters.length, fixtures.length);
  for (const [, file] of fixtures)
    assert.ok(
      adapters.some((adapter) =>
        adapter.extensions.includes(path.extname(file)),
      ),
      file,
    );
});

const requiredCompilers = new Set(
  (process.env.CLEANSER_REQUIRED_COMPILERS ?? "").split(",").filter(Boolean),
);
const invalidSources = new Map([
  ["Rust", "fn broken("],
  ["C#", "public class {"],
  ["Go", "package"],
  ["PHP", "<?php function broken( {"],
  ["Ruby", "def"],
  ["Swift", "func broken("],
  ["Kotlin", "fun broken("],
  ["Dart", "void main( {"],
  ["PowerShell", "function {"],
]);

for (const [name, file, source, changed, formatted = source] of fixtures) {
  test(`${name}: compares unchanged or formatted input and detects changed output`, async (t) => {
    const same = await compare(source, formatted, file);
    assert.equal(same.applicable, true);
    if (same.status === "unavailable") {
      assert.ok(
        !requiredCompilers.has(name),
        `${name} is required: ${same.difference}`,
      );
      return t.skip(same.difference);
    }
    assert.equal(same.status, "equivalent", JSON.stringify(same));
    const different = await compare(source, changed, file);
    assert.equal(different.status, "mismatch", JSON.stringify(different));
    assert.equal(different.equivalent, false);
    if (invalidSources.has(name)) {
      const invalid = invalidSources.get(name);
      const failed = await compare(invalid, invalid, file);
      assert.equal(failed.status, "error", JSON.stringify(failed));
    }
  });
}

test("missing tools never report equivalent and unsupported formats stay not applicable", async () => {
  for (const [name, file, source] of fixtures) {
    if (["Shell", "Svelte", "Astro"].includes(name)) continue;
    const result = await compare(source, source, file, { toolDirectories: [] });
    assert.equal(result.status, "unavailable");
    assert.equal(result.equivalent, false);
  }
  assert.equal((await compare("a", "b", "a.md")).applicable, false);
});

test("invalid inputs and oversized source fail closed without running programs", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-compiler-test-"),
  );
  try {
    const marker = path.join(root, "marker");
    const python = `open(${JSON.stringify(marker)}, "w").write("executed")\n`;
    const compiled = await compare(python, python, "x.py");
    if (compiled.status !== "unavailable") {
      assert.equal(compiled.status, "equivalent", JSON.stringify(compiled));
      await assert.rejects(fs.access(marker));
      assert.equal((await compare("if :", "if :", "x.py")).status, "error");
      assert.equal(
        (
          await compare(
            "ATTACH DATABASE ':memory:' AS other",
            "ATTACH DATABASE ':memory:' AS other",
            "x.sql",
          )
        ).status,
        "error",
      );
    } else t.diagnostic(compiled.difference);
    assert.equal((await compare("if then", "if then", "x.sh")).status, "error");
    assert.equal(
      (await compare("x".repeat(2 * 1024 * 1024 + 1), "", "x.py")).status,
      "error",
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("verify CLI reports missing tool separately and exits nonzero without altering sources", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-compiler-cli-"),
  );
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  try {
    const env = { ...process.env, PATH: "" };
    const init = spawnSync(process.execPath, [cli, "init"], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    assert.equal(init.status, 0, init.stderr);
    const file = path.join(root, "sample.py");
    const source = "value = 1\n";
    await fs.writeFile(file, source);
    const report = spawnSync(
      process.execPath,
      [cli, "verify", "--compiler", "--format=json"],
      { cwd: root, encoding: "utf8", env },
    );
    assert.equal(report.status, 1, report.stderr);
    const parsed = JSON.parse(report.stdout);
    assert.equal(parsed.summary.compilerUnavailable, 1);
    assert.equal(parsed.files[0].compilerOutputStatus, "unavailable");
    assert.equal(parsed.files[0].compilerOutputEquivalent, false);
    assert.equal(await fs.readFile(file, "utf8"), source);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("does not launch project-local compiler executables", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-untrusted-tool-"),
  );
  try {
    const directory = path.join(root, "bin");
    await fs.mkdir(directory);
    const fake = path.join(
      directory,
      process.platform === "win32" ? "python3.exe" : "python3",
    );
    await fs.writeFile(fake, "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    const report = await compare("x = 1", "x = 1", path.join(root, "a.py"), {
      toolDirectories: [directory],
      projectRoot: root,
    });
    assert.equal(report.status, "unavailable");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
