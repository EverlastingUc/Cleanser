import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  analyzeProject,
  applySafeFixPlan,
  createSafeFixPlan,
  getSafeQuickFix,
} from "../src/analyzer.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { buildDependencyGraph } from "../src/dependency-graph.js";
import { auditProject } from "../src/project-audit.js";

async function project(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-group1-"));
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("aggressive type import fixes remove only unused named bindings", async () => {
  await project(async (root) => {
    const source =
      'import type { Used, Unused as Spare, Last } from "./types";\nexport type Result = Used;\n';
    const file = path.join(root, "sample.ts");
    await fs.writeFile(file, source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const spare = findings.find(
      (f) =>
        f.ruleId === "unused-import" &&
        source.slice(f.start, f.end) === "Spare",
    );
    assert.ok(spare);
    const plan = createSafeFixPlan(source, file, [spare], {
      mode: "aggressive",
    });
    assert.equal(
      applySafeFixPlan(source, plan),
      'import type { Used, Last } from "./types";\nexport type Result = Used;\n',
    );
    assert.equal(
      createSafeFixPlan(source, file, [spare], { mode: "safe" }).fixes.length,
      0,
    );
    assert.equal(
      createSafeFixPlan(source, file, [spare], {
        mode: "aggressive",
        rule_approvals: { "unused-import": "DECLINE" },
      }).fixes.length,
      0,
    );
    assert.throws(() => applySafeFixPlan(source + "\n", plan), /stale/);
  });
});

test("type import removal rejects used bindings, comments and runtime imports", () => {
  for (const source of [
    'import type { Used } from "./types"; export type Result = Used;',
    'import type { Used } from "./types"; export { Used };',
    'import type { Used } from "./types"; /** @type {Used} */ export const x = 1;',
    'import type { Used /* keep */ } from "./types"; export const x = 1;',
    'import { Used } from "./types"; export const x = 1;',
  ]) {
    const start = source.indexOf("Used");
    const plan = createSafeFixPlan(
      source,
      "sample.ts",
      [{ ruleId: "unused-import", start, end: start + 4 }],
      { mode: "aggressive" },
    );
    assert.equal(plan.fixes.length, 0, source);
  }
});

test("verified path normalization requires matching disk snapshots and existing targets", async () => {
  await project(async (root) => {
    const file = path.join(root, "sample.ts");
    const source = 'import { x } from "./lib/./value.js";\nexport { x };\n';
    await fs.mkdir(path.join(root, "lib"));
    await fs.writeFile(
      path.join(root, "lib", "value.js"),
      "export const x = 1;",
    );
    await fs.writeFile(file, source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const finding = findings.find(
      (f) => f.ruleId === "import-path-normalization",
    );
    assert.ok(finding);
    const plan = createSafeFixPlan(source, file, [finding]);
    assert.equal(applySafeFixPlan(source, plan), source.replace("/./", "/"));
    await fs.writeFile(file, source + "// changed");
    assert.equal(
      getSafeQuickFix(source, file, finding.ruleId, finding.start, finding.end),
      undefined,
    );
  });
});

test("normalization leaves traversal, suffixes and missing targets for review", async () => {
  await project(async (root) => {
    const file = path.join(root, "sample.ts");
    for (const specifier of [
      "./lib/../value.js",
      "./lib/./value.js?raw",
      "./missing/./value.js",
      "./lib//./value.js",
    ]) {
      const source = 'import "' + specifier + '";';
      await fs.writeFile(file, source);
      const start = source.indexOf('"');
      assert.equal(
        getSafeQuickFix(
          source,
          file,
          "import-path-normalization",
          start,
          source.length - 1,
        ),
        undefined,
        specifier,
      );
    }
  });
});

test("module reachability includes import types and import-equals", async () => {
  await project(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "fixture", main: "./entry.ts" }),
    );
    await fs.writeFile(
      path.join(root, "entry.ts"),
      'import A = require("./a"); export type B = import("./b").B; export { A };',
    );
    await fs.writeFile(path.join(root, "a.ts"), "export const a = 1;");
    await fs.writeFile(path.join(root, "b.ts"), "export type B = string;");
    await fs.writeFile(
      path.join(root, "orphan.ts"),
      "export const orphan = 1;",
    );
    const graph = await buildDependencyGraph({ root, config: DEFAULT_CONFIG });
    assert.deepEqual(graph.edges.map((edge) => edge.targetPath).sort(), [
      "a.ts",
      "b.ts",
    ]);
    const report = await auditProject({ root });
    assert.deepEqual(
      report.findings
        .filter((f) => f.ruleId === "unused-module-candidate")
        .map((f) => f.filePath),
      ["orphan.ts"],
    );
  });
});

test("native JavaScript removal preserves import side effects and evaluation order", async () => {
  await project(async (root) => {
    const { spawnSync } = await import("node:child_process");
    const file = path.join(root, "sample.mjs");
    await fs.writeFile(
      path.join(root, "dep.mjs"),
      'console.log("dep"); export const unused = 1;',
    );
    const source =
      'import { unused } from "./dep.mjs";\nconsole.log("main");\n';
    await fs.writeFile(file, source);
    const run = () => spawnSync(process.execPath, [file], { encoding: "utf8" });
    const before = run();
    assert.equal(before.status, 0, before.stderr);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const plan = createSafeFixPlan(
      source,
      file,
      findings.filter(
        (f) => f.filePath === "sample.mjs" && f.ruleId === "unused-import",
      ),
      { mode: "aggressive" },
    );
    const updated = applySafeFixPlan(source, plan);
    assert.equal(updated, 'import "./dep.mjs";\nconsole.log("main");\n');
    await fs.writeFile(file, updated);
    const after = run();
    assert.equal(after.status, 0, after.stderr);
    assert.equal(before.stdout, after.stdout);
    assert.equal(after.stdout, "dep\nmain\n");
    const next = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.equal(
      next.filter(
        (f) => f.filePath === "sample.mjs" && f.ruleId === "unused-import",
      ).length,
      0,
    );
  });
});

test("runtime fixes retain other bindings and refuse direct eval and JSX", () => {
  const plan = (source, file, name) => {
    const start = source.indexOf(name);
    return createSafeFixPlan(
      source,
      file,
      [{ ruleId: "unused-import", start, end: start + name.length }],
      { mode: "aggressive" },
    );
  };
  for (const [source, name, expected] of [
    [
      'import Spare, { used } from "./dep.mjs"; console.log(used);',
      "Spare",
      'import { used } from "./dep.mjs"; console.log(used);',
    ],
    [
      'import used, * as Spare from "./dep.mjs"; console.log(used);',
      "Spare",
      'import used from "./dep.mjs"; console.log(used);',
    ],
    [
      'import { type Spare, used } from "./dep"; console.log(used);',
      "Spare",
      'import { used } from "./dep"; console.log(used);',
    ],
  ]) {
    const file = source.includes("type Spare") ? "sample.ts" : "sample.mjs";
    assert.equal(applySafeFixPlan(source, plan(source, file, name)), expected);
  }
  for (const source of [
    'import Spare from "./dep.mjs"; eval("Spare");',
    'import Spare from "./dep.mjs"; export { Spare };',
    'import Spare from "./dep.mjs"; console.log(Spare);',
    'import Spare from "./dep.mjs"; const element = <div/>;',
  ])
    assert.equal(plan(source, "sample.mjs", "Spare").fixes.length, 0, source);
});

test("two removable type-only imports cannot jointly turn a module into a script", () => {
  const source =
    'import type { Alpha } from "./a"; import type { Beta } from "./b";';
  const findings = ["Alpha", "Beta"].map((name) => ({
    ruleId: "unused-import",
    start: source.indexOf(name),
    end: source.indexOf(name) + name.length,
  }));
  assert.equal(
    createSafeFixPlan(source, "sample.ts", findings, { mode: "aggressive" })
      .fixes.length,
    0,
  );
});

test("detects unrooted recursive function groups but preserves reachable and exported functions", async () => {
  await project(async (root) => {
    const source = [
      "function deadA() { deadB(); }",
      "function deadB() { deadA(); }",
      "function self() { self(); }",
      "function alive() { helper(); }",
      "function helper() { alive(); }",
      "function exposed() { exposed(); }",
      "export { exposed as publicFn };",
      "export const result = alive;",
    ].join("\n");
    await fs.writeFile(path.join(root, "sample.ts"), source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    const names = findings
      .filter((f) => f.ruleId === "unused-function")
      .map((f) => source.slice(f.start, f.end));
    assert.deepEqual(names.sort(), ["deadA", "deadB", "self"]);
  });
});

test("path normalization checks native traversal, including symlink boundaries", async () => {
  await project(async (root) => {
    const dir = path.join(root, "lib");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(root, "value.mjs"), "export const value = 1;");
    const file = path.join(root, "sample.mjs");
    const source = 'export { value } from "./lib/../value.mjs";';
    await fs.writeFile(file, source);
    const start = source.indexOf('"');
    const fix = getSafeQuickFix(
      source,
      file,
      "import-path-normalization",
      start,
      source.length - 1,
    );
    assert.equal(fix?.newText, '"./value.mjs"');
    const nested = path.join(root, "nested");
    await fs.mkdir(path.join(nested, "sub"), { recursive: true });
    await fs.writeFile(
      path.join(nested, "value.mjs"),
      "export const value = 2;",
    );
    try {
      await fs.symlink(
        path.join(nested, "sub"),
        path.join(root, "link"),
        "dir",
      );
    } catch (error) {
      if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return;
      throw error;
    }
    const linked = source.replace("lib", "link");
    await fs.writeFile(file, linked);
    const originalTarget = realpathSync.native(
      root + path.sep + "link" + path.sep + ".." + path.sep + "value.mjs",
    );
    const normalizedTarget = realpathSync.native(path.join(root, "value.mjs"));
    const linkedFix = getSafeQuickFix(
      linked,
      file,
      "import-path-normalization",
      linked.indexOf('"'),
      linked.length - 1,
    );
    // Windows may resolve .. lexically before following a directory symlink.
    if (originalTarget === normalizedTarget) {
      assert.equal(linkedFix?.newText, '"./value.mjs"');
    } else {
      assert.equal(linkedFix, undefined);
    }
  });
});

test("package imports aliases protect referenced modules against orphan reports", async () => {
  await project(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "fixture",
        main: "./entry.mjs",
        imports: { "#helper": "./helper.mjs" },
      }),
    );
    await fs.writeFile(path.join(root, "entry.mjs"), 'import "#helper";');
    await fs.writeFile(
      path.join(root, "helper.mjs"),
      "export const helper = 1;",
    );
    await fs.writeFile(
      path.join(root, "orphan.mjs"),
      "export const orphan = 1;",
    );
    const report = await auditProject({ root });
    assert.deepEqual(
      report.findings
        .filter((f) => f.ruleId === "unused-module-candidate")
        .map((f) => f.filePath),
      ["orphan.mjs"],
    );
  });
});

test("normalization supports relative parent paths and literal dynamic imports with rule approvals", async () => {
  await project(async (root) => {
    await fs.mkdir(path.join(root, "src"));
    await fs.mkdir(path.join(root, "lib"));
    await fs.writeFile(
      path.join(root, "lib", "value.mjs"),
      "export const value = 1;",
    );
    const file = path.join(root, "src", "sample.mjs");
    const source = 'export const load = () => import("../lib/./value.mjs");';
    await fs.writeFile(file, source);
    const findings = (
      await analyzeProject({ root, config: DEFAULT_CONFIG })
    ).filter((f) => f.ruleId === "import-path-normalization");
    assert.equal(findings.length, 1);
    const plan = createSafeFixPlan(source, file, findings);
    assert.equal(applySafeFixPlan(source, plan), source.replace("/./", "/"));
    assert.equal(
      createSafeFixPlan(source, file, findings, {
        rule_approvals: { "import-path-normalization": "DECLINE" },
      }).fixes.length,
      0,
    );
    await fs.writeFile(file, applySafeFixPlan(source, plan));
    assert.equal(
      (await analyzeProject({ root, config: DEFAULT_CONFIG })).filter(
        (f) => f.ruleId === "import-path-normalization",
      ).length,
      0,
    );
  });
});

test("TypeScript runtime binding removal leaves the shared declaration present", () => {
  const source =
    'import { Spare, Used } from "./dep"; export const value = Used;';
  const start = source.indexOf("Spare");
  const plan = createSafeFixPlan(
    source,
    "sample.ts",
    [{ ruleId: "unused-import", start, end: start + 5 }],
    { mode: "aggressive" },
  );
  assert.equal(
    applySafeFixPlan(source, plan),
    'import { Used } from "./dep"; export const value = Used;',
  );
});
