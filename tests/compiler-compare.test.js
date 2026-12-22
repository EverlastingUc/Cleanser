import test from "node:test";
import assert from "node:assert/strict";
import { compareCompilerOutput } from "../src/compiler-compare.js";

test("compares JavaScript emitted from formatted TypeScript without running it", () => {
  const source = 'export const message:string="hello"';
  const formatted = 'export const message: string = "hello";\n';
  const comparison = compareCompilerOutput(source, formatted, "sample.ts");

  assert.equal(comparison.applicable, true);
  assert.equal(comparison.equivalent, true);
  assert.equal(comparison.method, "typescript-transpile-ast");
});

test("detects different emitted JavaScript and skips unsupported languages", () => {
  const changed = compareCompilerOutput(
    "export const value = 1;",
    "export const value = 2;",
    "sample.js",
  );
  assert.equal(changed.equivalent, false);
  assert.match(changed.difference, /different JavaScript syntax trees/);

  assert.deepEqual(
    compareCompilerOutput("text", "formatted text", "readme.md"),
    {
      applicable: false,
      equivalent: true,
      difference: undefined,
      method: "not-applicable",
    },
  );
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compareProjectCompilerOutput } from "../src/compiler-compare.js";

async function withCompilerProject(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-compiler-"));
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("compares project emits with module resolution and never writes outputs", async () => {
  await withCompilerProject(async (root) => {
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          declaration: true,
          types: [],
          outDir: "dist",
        },
        files: ["a.ts", "b.ts"],
      }),
    );
    const a = path.join(root, "a.ts");
    await fs.writeFile(a, "export const value: number = 1;");
    await fs.writeFile(
      path.join(root, "b.ts"),
      'import { value } from "./a"; export const result = value;',
    );
    const same = await compareProjectCompilerOutput(
      root,
      new Map([[a, "export const value:number=1;\n"]]),
    );
    assert.equal(same.equivalent, true, JSON.stringify(same));
    const changed = await compareProjectCompilerOutput(
      root,
      new Map([[a, "export const value: number = 2;"]]),
    );
    assert.equal(changed.equivalent, false);
    assert.ok(changed.differences.some((d) => d.includes("a.js")));
    for (const name of ["dist", ".cleanser-virtual-emit"])
      await assert.rejects(fs.access(path.join(root, name)));
  });
});

test("fails closed on project errors and rejects unsafe overlays", async () => {
  await withCompilerProject(async (root) => {
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, types: [] },
        files: ["a.ts"],
      }),
    );
    await fs.writeFile(path.join(root, "a.ts"), 'const value: number = "bad";');
    const result = await compareProjectCompilerOutput(root);
    assert.equal(result.equivalent, false);
    assert.ok(result.differences.length > 0);
    await assert.rejects(
      compareProjectCompilerOutput(
        root,
        new Map([[path.join(root, "../outside.ts"), ""]]),
      ),
      /outside/,
    );
  });
});

test("compares referenced projects and detects invalid reference cycles", async () => {
  await withCompilerProject(async (root) => {
    await fs.mkdir(path.join(root, "lib"));
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [{ path: "./lib" }],
      }),
    );
    const child = path.join(root, "lib/tsconfig.json");
    await fs.writeFile(
      child,
      JSON.stringify({
        compilerOptions: { composite: true, types: [] },
        files: ["index.ts"],
      }),
    );
    const source = path.join(root, "lib/index.ts");
    await fs.writeFile(source, "export const value = 1;");
    const result = await compareProjectCompilerOutput(
      root,
      new Map([[source, "export const value = 2;"]]),
    );
    assert.equal(result.equivalent, false);
    assert.ok(result.differences.some((d) => d.includes("index.js")));
    await fs.writeFile(
      child,
      JSON.stringify({ files: [], references: [{ path: ".." }] }),
    );
    const cycle = await compareProjectCompilerOutput(root);
    assert.equal(cycle.equivalent, false);
    assert.ok(cycle.differences.some((d) => d.includes("Circular")));
  });
});

test("preserves optional chain boundaries and directive parentheses", () => {
  assert.equal(
    compareCompilerOutput("const x = (a?.b).c;", "const x = a?.b.c;", "a.js")
      .equivalent,
    false,
  );
  assert.equal(
    compareCompilerOutput('("use strict");', '"use strict";', "a.js")
      .equivalent,
    false,
  );
});

test("emitted syntax comparison retains tagged template raw text and JSX content", () => {
  assert.equal(
    compareCompilerOutput("tag(`a\\n`);", "tag(`a\n`);", "a.js").equivalent,
    false,
  );
  assert.equal(
    compareCompilerOutput(
      "const x = <p>hello</p>;",
      "const x = <p>bye</p>;",
      "a.jsx",
    ).equivalent,
    false,
  );
});

test("accepts a root directory alias while rejecting escaping replacement paths", async () => {
  await withCompilerProject(async (parent) => {
    const root = path.join(parent, "real");
    await fs.mkdir(root);
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { types: [] },
        files: ["a.ts"],
      }),
    );
    await fs.writeFile(path.join(root, "a.ts"), "export const value = 1;");
    const alias = path.join(parent, "alias");
    await fs.symlink(root, alias, "junction");
    const comparison = await compareProjectCompilerOutput(
      alias,
      new Map([[path.join(alias, "a.ts"), "export const value = 2;"]]),
    );
    assert.equal(comparison.equivalent, false);
    assert.ok(comparison.differences.some((d) => d.includes("a.js")));
    await fs.writeFile(
      path.join(parent, "outside.ts"),
      "export const value = 3;",
    );
    await assert.rejects(
      compareProjectCompilerOutput(
        alias,
        new Map([[path.join(parent, "outside.ts"), "export const value = 4;"]]),
      ),
      /outside/,
    );
  });
});
