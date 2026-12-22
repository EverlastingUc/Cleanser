import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { typecheckProject } from "../src/typecheck.js";

const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function withProject(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-typecheck-"));
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("skips type checking clearly when tsconfig.json is absent", async () => {
  await withProject(async (root) => {
    const result = await typecheckProject({ root });
    assert.deepEqual(result, {
      configured: false,
      fileCount: 0,
      diagnostics: [],
    });
  });
});

test("reports TypeScript errors deterministically without emitting files", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: false,
          outDir: "dist",
          target: "ES2022",
        },
        include: ["src/**/*.ts"],
      }),
    );
    await fs.writeFile(
      path.join(root, "src", "app.ts"),
      'const value: number = "wrong";\n',
    );

    const first = await typecheckProject({ root });
    const second = await typecheckProject({ root });
    assert.deepEqual(first, second);
    assert.equal(first.configured, true);
    assert.equal(first.fileCount, 1);
    assert.ok(
      first.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === 2322 &&
          diagnostic.filePath === "src/app.ts" &&
          diagnostic.line === 1,
      ),
    );
    await assert.rejects(fs.access(path.join(root, "dist")));
  });
});

test("typecheck CLI emits JSON diagnostics and exits nonzero on type errors", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, noEmit: false },
        files: ["app.ts"],
      }),
    );
    await fs.writeFile(path.join(root, "app.ts"), "const value: string = 1;");

    const result = spawnSync(
      process.execPath,
      [cliPath, "typecheck", "--format=json"],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.configured, true);
    assert.ok(report.diagnostics.some((item) => item.code === 2322));
    await assert.rejects(fs.access(path.join(root, "app.js")));
  });
});

test("rejects linked or non-file TypeScript project configs", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "tsconfig.json"));
    await assert.rejects(typecheckProject({ root }), /regular project file/);
  });
});

test("checks referenced solution projects without building or emitting", async () => {
  await withProject(async (root) => {
    for (const name of ["lib", "app"]) await fs.mkdir(path.join(root, name));
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [{ path: "./lib" }, { path: "./app" }],
      }),
    );
    const options = {
      composite: true,
      strict: true,
      outDir: "dist",
      types: [],
    };
    await fs.writeFile(
      path.join(root, "lib/tsconfig.json"),
      JSON.stringify({
        compilerOptions: options,
        files: ["index.ts"],
      }),
    );
    await fs.writeFile(
      path.join(root, "app/tsconfig.json"),
      JSON.stringify({
        compilerOptions: options,
        files: ["index.ts"],
        references: [{ path: "../lib" }],
      }),
    );
    await fs.writeFile(
      path.join(root, "lib/index.ts"),
      "export const value: number = 1;",
    );
    await fs.writeFile(
      path.join(root, "app/index.ts"),
      'import { value } from "../lib";\nexport const wrong: string = value;',
    );
    const result = await typecheckProject({ root });
    assert.equal(result.fileCount, 2);
    assert.ok(
      result.diagnostics.some(
        (d) => d.code === 2322 && d.filePath === "app/index.ts",
      ),
      JSON.stringify(result.diagnostics),
    );
    assert.ok(
      !result.diagnostics.some((d) => [6305, 6379].includes(d.code)),
      JSON.stringify(result.diagnostics),
    );
    for (const name of [
      "lib/dist",
      "app/dist",
      "lib/tsconfig.tsbuildinfo",
      "app/tsconfig.tsbuildinfo",
    ])
      await assert.rejects(fs.access(path.join(root, name)));
  });
});

test("reports missing, outside-root and circular project references", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "child"));
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [
          { path: "./child" },
          { path: "./missing" },
          { path: "../outside" },
        ],
      }),
    );
    await fs.writeFile(
      path.join(root, "child/tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [{ path: ".." }],
      }),
    );
    const result = await typecheckProject({ root });
    for (const code of [90001, 90002, 90003])
      assert.ok(
        result.diagnostics.some((d) => d.code === code),
        JSON.stringify(result.diagnostics),
      );
  });
});
