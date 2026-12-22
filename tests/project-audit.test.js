import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { auditProject } from "../src/project-audit.js";

async function withProject(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-audit-"));
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("project audit deterministically reports file, directory, and config candidates", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, ".gitignore"),
      [
        "node_modules/",
        "dist/",
        "build/",
        "coverage/",
        ".cleanser-backups/",
      ].join("\n"),
    );
    await fs.writeFile(path.join(root, "empty.txt"), "");
    await fs.writeFile(path.join(root, "scratch.tmp"), "temporary");
    await fs.writeFile(path.join(root, "old.bak"), "backup");
    await fs.writeFile(path.join(root, "run.log"), "log");
    await fs.writeFile(path.join(root, ".prettierrc"), '{"semi":true}');
    await fs.mkdir(path.join(root, "nested"), { recursive: true });
    await fs.writeFile(
      path.join(root, "nested", ".prettierrc"),
      '{"semi":true}',
    );
    await fs.mkdir(path.join(root, "empty-directory"));
    await fs.mkdir(path.join(root, "dist"));
    await fs.mkdir(path.join(root, "node_modules"));

    const first = await auditProject({ root });
    const second = await auditProject({ root });
    const ruleIds = new Set(first.findings.map((item) => item.ruleId));
    for (const ruleId of [
      "empty-file",
      "empty-directory",
      "temporary-file",
      "backup-file",
      "log-file",
      "build-artifact",
      "duplicate-configuration",
    ]) {
      assert.ok(ruleIds.has(ruleId), `Expected audit finding ${ruleId}.`);
    }
    assert.equal(ruleIds.has("missing-gitignore-entry"), false);
    assert.deepEqual(first, second);
    assert.equal(
      await fs.readFile(path.join(root, "old.bak"), "utf8"),
      "backup",
    );
    assert.equal(first.summary.fileCount, 7);
  });
});

test("audit reports missing ignore entries only for existing generated directories", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "dist"));
    await fs.writeFile(path.join(root, "app.js"), "const value = 1;");

    const result = await auditProject({ root });
    const missing = result.findings.filter(
      (item) => item.ruleId === "missing-gitignore-entry",
    );
    assert.deepEqual(
      missing.map((item) => item.message),
      ["Add an ignore pattern for the existing dist/ directory."],
    );
  });
});

test("audit flags likely empty JavaScript and TypeScript test files", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "src", "__tests__"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src", "empty.test.js"),
      "export const helper = true;\n",
    );
    await fs.writeFile(
      path.join(root, "src", "valid.spec.ts"),
      'import { test } from "node:test";\ntest("works", () => {});\n',
    );
    await fs.writeFile(
      path.join(root, "src", "__tests__", "syntax-error.js"),
      "const = ;\n",
    );

    const result = await auditProject({ root });
    const candidates = result.findings.filter(
      (item) => item.ruleId === "test-file-without-tests",
    );
    assert.deepEqual(
      candidates.map((item) => item.filePath),
      ["src/empty.test.js"],
    );
    assert.ok(candidates.every((item) => item.severity === "info"));
    assert.match(
      candidates[0].message,
      /dynamic registration may not be detected/,
    );
  });
});

test("project audit identifies framework and build metadata and reports bounded analysis coverage", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        engines: { node: ">=20" },
        dependencies: {
          react: "^19.0.0",
          next: "^15.0.0",
          vue: "^3.0.0",
          "@angular/core": "^19.0.0",
          svelte: "^5.0.0",
          express: "^5.0.0",
          "@nestjs/core": "^11.0.0",
        },
      }),
    );
    await fs.writeFile(
      path.join(root, "requirements.txt"),
      "Django>=5.0\nFlask[async]>=3.0\n",
    );
    await fs.writeFile(
      path.join(root, "composer.json"),
      JSON.stringify({ require: { "laravel/framework": "^12.0" } }),
    );
    await fs.writeFile(
      path.join(root, "pom.xml"),
      "<dependency>org.springframework.boot</dependency>",
    );
    await fs.writeFile(path.join(root, "App.csproj"), "<Project />");
    await fs.writeFile(
      path.join(root, "Cargo.toml"),
      "[package]\nname='app'\n",
    );
    await fs.writeFile(
      path.join(root, "go.mod"),
      "module example.invalid/app\n",
    );
    await fs.writeFile(path.join(root, "CMakeLists.txt"), "project(app)\n");

    const result = await auditProject({ root });
    const detections = result.findings.filter(
      (item) => item.ruleId === "framework-detected",
    );
    assert.equal(result.summary.frameworkCount, 16);
    assert.equal(result.summary.frameworkAnalysis.inspectedProjectCount, 16);
    assert.deepEqual(
      [
        ...new Set(
          detections.map(
            (item) => item.message.match(/Detected likely (.*?) project/)[1],
          ),
        ),
      ].sort(),
      [
        ".NET",
        "CMake",
        "Cargo",
        "Django",
        "Express",
        "Flask",
        "Go module",
        "Angular",
        "NestJS",
        "Next.js",
        "Node.js",
        "React",
        "Laravel",
        "Spring",
        "Svelte",
        "Vue",
      ].sort(),
    );
    assert.ok(
      detections.every((item) =>
        /bounded framework inspection/.test(item.message),
      ),
    );
  });
});

test("detects byte-identical files with the same extension", async () => {
  await withProject(async (root) => {
    const original = Buffer.from("same useful content\n", "utf8");
    await fs.writeFile(path.join(root, "first.ts"), original);
    await fs.writeFile(path.join(root, "copy.ts"), original);
    await fs.writeFile(path.join(root, "different.js"), original);

    const result = await auditProject({ root });
    const duplicates = result.findings.filter(
      (finding) => finding.ruleId === "duplicate-file",
    );

    assert.deepEqual(
      duplicates.map(({ filePath, message }) => ({ filePath, message })),
      [
        {
          filePath: "first.ts",
          message: "File content exactly matches copy.ts.",
        },
      ],
    );
    assert.deepEqual(await fs.readFile(path.join(root, "copy.ts")), original);
  });
});

test("audits JavaScript imports against declared npm dependencies", async () => {
  await withProject(async (root) => {
    const manifest = {
      name: "sample-app",
      version: "1.0.0",
      engines: { vscode: "^1.90.0" },
      dependencies: { "known-package": "^1.0.0", repeated: "^2.0.0" },
      devDependencies: {
        "known-package": "^2.0.0",
        repeated: "^2.0.0",
        "unused-tool": "^3.0.0",
      },
    };
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify(manifest),
    );
    await fs.writeFile(
      path.join(root, "package-lock.json"),
      JSON.stringify({
        name: manifest.name,
        version: manifest.version,
        lockfileVersion: 3,
        packages: {
          "": {
            name: manifest.name,
            version: manifest.version,
            dependencies: manifest.dependencies,
            devDependencies: manifest.devDependencies,
          },
        },
      }),
    );
    await fs.writeFile(
      path.join(root, "sample.js"),
      [
        'import "node:fs";',
        'import * as vscode from "vscode";',
        'import "known-package/subpath";',
        'import "repeated";',
        'import("@scope/missing/subpath");',
        'require("missing-commonjs-package");',
        'import "@/local-alias";',
        'import("https://example.invalid/remote-module.js");',
        'import "./local-module.js";',
      ].join("\n"),
    );

    const result = await auditProject({ root });
    const byRule = (ruleId) =>
      result.findings.filter((item) => item.ruleId === ruleId);

    assert.deepEqual(
      byRule("missing-dependency").map(({ message }) => message),
      [
        'External package "@scope/missing" is imported but is not listed in package.json.',
        'External package "missing-commonjs-package" is imported but is not listed in package.json.',
      ],
    );
    assert.equal(byRule("dependency-version-conflict").length, 1);
    assert.equal(byRule("duplicate-dependency").length, 1);
    assert.equal(byRule("unused-dependency").length, 1);
    assert.equal(byRule("lockfile-mismatch").length, 0);
    assert.equal(
      byRule("missing-dependency").some((item) =>
        item.message.includes('"vscode"'),
      ),
      false,
    );
  });
});

test("recognizes package references in supported configuration", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: {
          "@scope/plugin": "1",
          "manifest-tool": "1",
          unused: "1",
          tool: "1",
        },
        toolConfig: { preset: "manifest-tool/config" },
      }),
    );
    await fs.writeFile(
      path.join(root, ".prettierrc"),
      JSON.stringify({ plugins: ["@scope/plugin"] }),
    );
    const result = await auditProject({ root });
    const messages = result.findings
      .filter((item) => item.ruleId === "unused-dependency")
      .map((item) => item.message);
    assert.equal(messages.length, 2);
    assert.ok(messages.some((message) => message.includes('"unused"')));
    assert.ok(messages.some((message) => message.includes('"tool"')));
  });
});

test("recognizes package names in scripts and common tool configuration", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: {
          "@scope/cli": "1",
          "babel-preset-demo": "1",
          "postcss-demo": "1",
          unused: "1",
        },
        scripts: { build: "npx --package=@scope/cli run-build" },
      }),
    );
    await fs.writeFile(
      path.join(root, ".babelrc"),
      JSON.stringify({ presets: ["babel-preset-demo"] }),
    );
    await fs.writeFile(
      path.join(root, "postcss.config.js"),
      'module.exports = { plugins: { "postcss-demo": {} } };',
    );
    const result = await auditProject({ root });
    const messages = result.findings
      .filter((item) => item.ruleId === "unused-dependency")
      .map((item) => item.message);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].includes('"unused"'));
  });
});

test("recognizes direct dependency executable names from npm lockfiles", async () => {
  await withProject(async (root) => {
    const dependencies = {
      "some-compiler": "1.0.0",
      "@scope/tools": "1.0.0",
      "single-tool": "1.0.0",
      unused: "1.0.0",
      "substring-tool": "1.0.0",
      "windows-compiler": "1.0.0",
    };
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        devDependencies: dependencies,
        scripts: {
          build:
            'compile --safe && "scoped-build" && single-tool; longer-command && winbuild.cmd',
        },
      }),
    );
    await fs.writeFile(
      path.join(root, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { devDependencies: dependencies },
          "node_modules/some-compiler": { bin: { compile: "cli.js" } },
          "node_modules/@scope/tools": {
            bin: { "scoped-build": "bin/run.js" },
          },
          "node_modules/single-tool": { bin: "cli.js" },
          "node_modules/substring-tool": { bin: { command: "bin.js" } },
          "node_modules/windows-compiler": { bin: { winbuild: "bin.js" } },
          "node_modules/unused": { bin: { "../compile": "bin.js" } },
        },
      }),
    );
    const result = await auditProject({ root });
    const messages = result.findings
      .filter((item) => item.ruleId === "unused-dependency")
      .map((item) => item.message);
    assert.equal(messages.length, 2);
    assert.ok(messages.some((message) => message.includes('"unused"')));
    assert.ok(messages.some((message) => message.includes('"substring-tool"')));
  });
});

test("detects static package expressions and reports uncertain dynamic loads", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        dependencies: {
          "known-lib": "1",
          "resolve-lib": "1",
          "maybe-used": "1",
        },
      }),
    );
    await fs.writeFile(
      path.join(root, "app.js"),
      [
        'const a = require("known-" + "lib");',
        'const b = require.resolve("resolve-lib/config");',
        "const c = import(selected);",
        "const d = require.resolve(other);",
      ].join("\n"),
    );
    const result = await auditProject({ root });
    const unused = result.findings.filter(
      (item) => item.ruleId === "unused-dependency",
    );
    assert.equal(unused.length, 1);
    assert.match(unused[0].message, /maybe-used/);
    const dynamic = result.findings.filter(
      (item) => item.ruleId === "dynamic-dependency-reference",
    );
    assert.equal(dynamic.length, 1);
    assert.equal(dynamic[0].filePath, "app.js");
    assert.equal(dynamic[0].line, 3);
    assert.match(dynamic[0].message, /2 non-literal/);
  });
});

test("reports unreachable package modules only from resolvable declared entrypoints", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "audit-sample",
        main: "src/index.js",
        scripts: {
          start: "node ./scripts/server.js",
          build:
            "NODE_ENV=production node --enable-source-maps './scripts/build.js' && node \"scripts/postbuild.js\"",
          preview: "bun run ./scripts/preview.ts",
        },
      }),
    );
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.mkdir(path.join(root, "tests"), { recursive: true });
    await fs.mkdir(path.join(root, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(root, "src", "index.js"),
      'import "./used.js";\n',
    );
    await fs.writeFile(
      path.join(root, "src", "used.js"),
      "export const value = 1;\n",
    );
    await fs.writeFile(
      path.join(root, "src", "orphan.js"),
      "export const unused = 2;\n",
    );
    await fs.writeFile(
      path.join(root, "tests", "orphan.test.js"),
      "export const testEntry = 3;\n",
    );
    await fs.writeFile(
      path.join(root, "scripts", "server.js"),
      "export const server = true;\n",
    );
    await fs.writeFile(
      path.join(root, "scripts", "build.js"),
      "export const build = true;\n",
    );
    await fs.writeFile(
      path.join(root, "scripts", "postbuild.js"),
      "export const postbuild = true;\n",
    );
    await fs.writeFile(
      path.join(root, "scripts", "preview.ts"),
      "export const preview = true;\n",
    );

    const report = await auditProject({ root });
    const unused = report.findings.filter(
      (item) => item.ruleId === "unused-module-candidate",
    );
    assert.deepEqual(
      unused.map((item) => item.filePath),
      ["src/orphan.js"],
    );
    assert.match(unused[0].message, /Dynamic imports, framework conventions/);
    assert.equal(
      await fs.readFile(path.join(root, "src", "orphan.js"), "utf8"),
      "export const unused = 2;\n",
    );
  });

  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "no-entrypoint",
        scripts: { start: "cross-env node ./app.js" },
      }),
    );
    await fs.writeFile(path.join(root, "app.js"), "export const app = true;\n");
    await fs.writeFile(
      path.join(root, "helper.js"),
      "export const helper = true;\n",
    );

    const report = await auditProject({ root });
    assert.equal(
      report.findings.some((item) => item.ruleId === "unused-module-candidate"),
      false,
    );
  });
});

test("uses direct package-script files as roots without a main entrypoint", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "script-entrypoint",
        scripts: { start: "node ./src/server.js" },
      }),
    );
    await fs.writeFile(
      path.join(root, "src", "server.js"),
      'import "./server-helper.js";\n',
    );
    await fs.writeFile(
      path.join(root, "src", "server-helper.js"),
      "export const helper = true;\n",
    );
    await fs.writeFile(
      path.join(root, "src", "orphan.js"),
      "export const unused = true;\n",
    );

    const report = await auditProject({ root });
    assert.deepEqual(
      report.findings
        .filter((item) => item.ruleId === "unused-module-candidate")
        .map((item) => item.filePath),
      ["src/orphan.js"],
    );
  });
});

test("reports unreferenced assets as informational candidates without deleting files", async () => {
  await withProject(async (root) => {
    await fs.mkdir(path.join(root, "public"), { recursive: true });
    await fs.mkdir(path.join(root, "src", "assets", "a"), {
      recursive: true,
    });
    await fs.mkdir(path.join(root, "src", "assets", "b"), {
      recursive: true,
    });
    await fs.writeFile(path.join(root, "public", "logo.png"), "logo");
    await fs.writeFile(
      path.join(root, "src", "assets", "a", "icon.svg"),
      "<svg></svg>",
    );
    await fs.writeFile(
      path.join(root, "src", "assets", "b", "icon.svg"),
      "<svg></svg>",
    );
    await fs.writeFile(path.join(root, "src", "assets", "orphan.jpg"), "image");
    await fs.writeFile(path.join(root, "index.html"), '<img src="/logo.png">');
    await fs.writeFile(
      path.join(root, "src", "app.css"),
      'header { background: url("./assets/a/icon.svg"); }',
    );

    const report = await auditProject({ root });
    const candidates = report.findings.filter(
      (item) => item.ruleId === "unused-asset-candidate",
    );
    assert.deepEqual(
      candidates.map((item) => item.filePath),
      ["src/assets/b/icon.svg", "src/assets/orphan.jpg"],
    );
    assert.ok(candidates.every((item) => item.severity === "info"));
    assert.match(candidates[1].message, /dynamic paths/);
    assert.equal(
      await fs.readFile(path.join(root, "src", "assets", "orphan.jpg"), "utf8"),
      "image",
    );
  });
});

test("reports only obvious orphaned root TypeScript and JavaScript configs", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    await fs.writeFile(
      path.join(root, "jsconfig.json"),
      JSON.stringify({ compilerOptions: { checkJs: true } }),
    );

    const report = await auditProject({ root });
    const candidates = report.findings.filter(
      (item) => item.ruleId === "orphaned-configuration-candidate",
    );
    assert.deepEqual(
      candidates.map((item) => item.filePath),
      ["jsconfig.json", "tsconfig.json"],
    );
    assert.ok(candidates.every((item) => item.severity === "info"));
    assert.equal(
      await fs.readFile(path.join(root, "tsconfig.json"), "utf8"),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
  });

  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    await fs.writeFile(
      path.join(root, "jsconfig.json"),
      JSON.stringify({ compilerOptions: { checkJs: true } }),
    );
    await fs.writeFile(path.join(root, "app.ts"), "export {};");
    await fs.writeFile(path.join(root, "app.js"), "export {};");

    const report = await auditProject({ root });
    assert.equal(
      report.findings.some(
        (item) => item.ruleId === "orphaned-configuration-candidate",
      ),
      false,
    );
  });
});

test("detects package-lock drift and malformed dependency manifests", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "sample-app",
        version: "2.0.0",
        dependencies: { runtime: "^1.0.0" },
      }),
    );
    await fs.writeFile(
      path.join(root, "package-lock.json"),
      JSON.stringify({
        name: "old-app-name",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": {
            name: "old-app-name",
            version: "1.0.0",
            dependencies: { runtime: "^2.0.0" },
          },
        },
      }),
    );

    const result = await auditProject({ root });
    const lockFinding = result.findings.find(
      (item) => item.ruleId === "lockfile-mismatch",
    );
    assert.match(lockFinding.message, /package name, the package version/);
    assert.match(lockFinding.message, /dependencies/);
    assert.equal(lockFinding.severity, "warning");

    await fs.writeFile(path.join(root, "package.json"), "{ invalid json");
    const malformed = await auditProject({ root });
    assert.ok(
      malformed.findings.some(
        (item) => item.ruleId === "invalid-package-manifest",
      ),
    );

    await fs.writeFile(
      path.join(root, "package.json"),
      '{"name":"first","name":"second","version":"1.0.0"}',
    );
    const duplicateKeys = await auditProject({ root });
    assert.ok(
      duplicateKeys.findings.some(
        (item) => item.ruleId === "invalid-package-manifest",
      ),
    );

    await fs.rm(path.join(root, "package.json"));
    const orphanedLockfile = await auditProject({ root });
    assert.ok(
      orphanedLockfile.findings.some(
        (item) =>
          item.ruleId === "lockfile-mismatch" &&
          item.message.includes("without a root package.json"),
      ),
    );
  });
});

async function fixtureFiles(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      typeof content === "string" || Buffer.isBuffer(content)
        ? content
        : JSON.stringify(content),
    );
  }
}

test("package evidence includes workspace scripts, executable aliases, config shorthand and implicit consumers", async () => {
  await withProject(async (root) => {
    const dependencies = Object.fromEntries(
      [
        "@scope/explicit",
        "explicit",
        "typescript",
        "react",
        "@types/node",
        "prettier",
        "eslint",
        "eslint-plugin-import",
        "@tools/eslint-plugin",
        "@babel/preset-env",
        "babel-plugin-example",
        "workspace-cli",
        "shared",
        "shell-tool",
        "ci-tool",
        "installed-tool",
        "theme",
        "dist-only",
        "saved-only",
        "description-only",
        "from-types",
        "reexport",
        "nested-tool",
        "commonjs",
        "import-equals",
        "runtime-dynamic",
      ].map((name) => [name, "1"]),
    );
    await fixtureFiles(root, {
      "package.json": {
        workspaces: ["packages/*"],
        description: "description-only",
        dependencies,
        peerDependencies: { host: "*" },
        scripts: { check: "run-local && installed-command" },
      },
      "packages/api/package.json": {
        name: "workspace-cli",
        bin: { "run-local": "index.js" },
        dependencies: { shared: "1" },
        scripts: { build: "nested-tool" },
      },
      "packages/api/index.tsx":
        'export { x } from "reexport"; type T = import("from-types").T; import y = require("import-equals"); module.require("commonjs"); import("runtime-dynamic");',
      "node_modules/installed-tool/package.json": {
        name: "actual",
        bin: { "installed-command": "start.js" },
      },
      "package-lock.json": {
        packages: {
          "node_modules/ci-tool": { bin: { "ci-run": "./ci" } },
          "node_modules/shell-tool": { bin: { "sh-run": "./sh" } },
        },
      },
      ".github/workflows/test.yml": "steps:\n  - run: ci-run",
      "run.sh": "./node_modules/.bin/sh-run",
      ".prettierrc": { plugins: ["@scope/explicit"] },
      ".eslintrc.json": { plugins: ["import", "@tools"] },
      ".babelrc": { presets: ["@babel/env"], plugins: ["example"] },
      "style.css": '@import "theme/colors.css";',
      "dist/compiled.js": 'import "dist-only";',
      ".cleanser-backups/old.js": 'import "saved-only";',
    });
    const report = await auditProject({ root });
    const candidates = report.findings.filter(
      (f) => f.ruleId === "unused-dependency",
    );
    assert.deepEqual(
      candidates.map((f) => f.message.split('"')[1]),
      ["description-only", "dist-only", "explicit", "saved-only"],
    );
    assert.ok(
      candidates.every(
        (f) => f.severity === "info" && f.message.includes("generated"),
      ),
    );
    assert.deepEqual(report, await auditProject({ root }));
  });
});

test("incomplete dependency evidence reports bounded reads and the first dynamic location", async () => {
  await withProject(async (root) => {
    await fixtureFiles(root, {
      "package.json": {
        dependencies: { maybe: "1" },
        scripts: { start: "$TOOL start" },
      },
      "index.js": "// header\n  require(variable);\nimport(other);",
      ".prettierrc": Buffer.from([255]),
      "more/package.json": "{",
      "huge.js": " ".repeat(2_000_001),
      "jest.config.json": " ".repeat(2_000_001),
    });
    const { findings } = await auditProject({ root });
    const first = findings.find(
      (f) => f.ruleId === "dynamic-dependency-reference",
    );
    assert.deepEqual(
      [first.filePath, first.line, first.column],
      ["index.js", 2, 3],
    );
    assert.match(
      findings.find((f) => f.ruleId === "dependency-audit-incomplete").message,
      /4 unreadable.*1 script/,
    );
    assert.ok(findings.some((f) => f.ruleId === "package-source-incomplete"));
    assert.match(
      findings.find((f) => f.ruleId === "unused-dependency").message,
      /some evidence could not be scanned/,
    );
  });
});

test("installed manifest symlinks cannot supply executable aliases", async () => {
  await withProject(async (root) => {
    await fixtureFiles(root, {
      "package.json": {
        dependencies: { tool: "1" },
        scripts: { start: "external-bin" },
      },
      "real/package.json": { bin: { "external-bin": "./cmd" } },
    });
    await fs.mkdir(path.join(root, "node_modules"));
    await fs.symlink(
      path.join(root, "real"),
      path.join(root, "node_modules/tool"),
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.ok(
      (await auditProject({ root })).findings.some(
        (f) => f.ruleId === "unused-dependency" && f.message.includes('"tool"'),
      ),
    );
  });
});

test("module candidates respect package boundaries, recursive scripts, framework roots and uncertainty", async () => {
  await withProject(async (root) => {
    await fixtureFiles(root, {
      "package.json": {
        main: "start.js",
        browser: { "./start.js": "./web.js" },
        scripts: {
          a: "npm run b",
          b: "npm run a && node task.js",
          run: "sh -c 'node helper.js'",
          dev: "env FOO=1 node service.js",
        },
      },
      "start.js": "import(name);",
      "web.js": "export {};",
      "helper.js": "",
      "service.js": "",
      "task.js": "",
      "app/shop/page.ts": 'import "../../render.js"',
      "render.js": "",
      "generated/model.js": "",
      "root-orphan.js": "",
      "packages/one/package.json": {
        exports: { ".": { import: "./index.js" } },
        bin: { test: "./cli.js" },
      },
      "packages/one/index.js": 'export * from "./dep.js";',
      "packages/one/cli.js": "",
      "packages/one/dep.js": "",
      "packages/one/unreferenced.js": "",
      "packages/broken/package.json": { main: "absent.js" },
      "packages/broken/static.js": "",
      "packages/other/package.json": {},
      "packages/other/unknown.js": "",
      "packages/one/dist/cache.js": "",
    });
    const candidates = (await auditProject({ root })).findings.filter(
      (f) => f.ruleId === "unused-module-candidate",
    );
    assert.deepEqual(
      candidates.map((f) => [f.filePath, f.packageRoot, f.confidence]),
      [
        ["packages/one/unreferenced.js", "packages/one", "static"],
        ["root-orphan.js", ".", "low"],
      ],
    );
    assert.ok(candidates.every((f) => f.severity === "info"));
  });
});

test("test discovery respects static runner settings, imported helpers and possible dynamic registration", async () => {
  await withProject(async (root) => {
    await fixtureFiles(root, {
      "package.json": { jest: { testMatch: ["<rootDir>/integration/*.js"] } },
      "integration/empty.js": "// no tests",
      "vitest.config.ts":
        'export default {test:{include:["fixtures/*.{js,ts}"]}};',
      "fixtures/empty.ts": "export {};",
      ".mocharc.json": { spec: ["checks/*.js"] },
      "checks/empty.js": "",
      "test/unit.js": 'const {it:run}=require("mocha"); run("test",()=>{});',
      "test/empty.js": "// only a comment",
      "one.spec.ts":
        'import {test as check} from "vitest"; check.each([1])("case",()=>{});',
      "two.test.ts": 'import {register} from "./helper"; register();',
      "three.spec.ts": 'import "./setup.js";',
      "four.test.ts":
        'import {it as check} from "@jest/globals"; check.only("test",()=>{});',
      "five.spec.ts": 'runner[name]("test", run);',
      "test-alias.js": 'import runner from "node:test"; runner("test",()=>{});',
    });
    const candidates = (await auditProject({ root })).findings.filter(
      (f) => f.ruleId === "test-file-without-tests",
    );
    assert.deepEqual(
      candidates.map((f) => f.filePath),
      [
        "checks/empty.js",
        "fixtures/empty.ts",
        "integration/empty.js",
        "test/empty.js",
      ],
    );
  });
});

test("nested orphan checks protect shared, inherited, referenced, installed and framework configurations", async () => {
  await withProject(async (root) => {
    await fixtureFiles(root, {
      "tsconfig.json": { references: [{ path: "./lib" }] },
      "lib/tsconfig.json": {},
      "tsconfig.base.json": {},
      "custom/tsconfig.json": {},
      "app/tsconfig.json": { extends: "../custom/tsconfig.json" },
      "dead/tsconfig.json": {},
      "dead/.eslintrc.json": {},
      "dead/.babelrc": {},
      "installed/tsconfig.json": {},
      "installed/package.json": {},
      "installed/node_modules/typescript/package.json": {},
      "nested/package.json": {
        scripts: { start: "command --config jsconfig.json" },
      },
      "nested/jsconfig.json": {},
    });
    const candidates = async () =>
      (await auditProject({ root })).findings
        .filter((f) => f.ruleId === "orphaned-configuration-candidate")
        .map((f) => f.filePath);
    assert.deepEqual(await candidates(), [
      "dead/.babelrc",
      "dead/.eslintrc.json",
      "dead/tsconfig.json",
    ]);
    await fixtureFiles(root, {
      "dead/component.vue": "<template>hello</template>",
    });
    assert.deepEqual(await candidates(), []);
  });
});

test("dynamic package subpaths and module-relative worker URLs protect review candidates", async () => {
  await withProject(async (root) => {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        main: "main.js",
        dependencies: {
          one: "1",
          "@tools/two": "1",
          three: "1",
          four: "1",
          unused: "1",
        },
      }),
    );
    await fs.writeFile(
      path.join(root, "main.js"),
      [
        'const pkg = flag ? "one" : "@tools/two";',
        'require.resolve(pkg + "/out/" + language + ".wasm");',
        "import(`three/${name}`);",
        'const alt = "four"; require(`${alt}/dist/${name}`);',
        'require("unused" + suffix);',
        'require("not-declared/" + name);',
        'new Worker(new URL("./worker.js", import.meta.url));',
        'new URL("./orphan.js", "https://example.invalid/");',
      ].join("\n"),
    );
    await fs.writeFile(path.join(root, "worker.js"), 'import "./helper.js";');
    for (const name of ["helper.js", "orphan.js"])
      await fs.writeFile(path.join(root, name), "export {};");
    const { findings } = await auditProject({ root });
    const byRule = (rule) => findings.filter((row) => row.ruleId === rule);
    assert.equal(byRule("unused-dependency").length, 1);
    assert.match(byRule("unused-dependency")[0].message, /"unused"/);
    assert.match(
      byRule("dynamic-dependency-reference")[0].message,
      /5 non-literal/,
    );
    assert.equal(byRule("missing-dependency").length, 0);
    assert.deepEqual(
      byRule("unused-module-candidate").map((f) => f.filePath),
      ["orphan.js"],
    );
  });
});
