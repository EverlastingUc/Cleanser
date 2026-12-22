import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { auditProject } from "../src/project-audit.js";
import { detectProjectFrameworks } from "../src/framework-detection.js";
import { analyzeProjectFrameworks } from "../src/framework-analysis.js";

const pkg = (name, extra = {}) =>
  JSON.stringify({ dependencies: { [name]: "1.0.0" }, ...extra });
const cases = [
  [
    223,
    { "package.json": pkg("react") },
    "App.tsx",
    'import {useState} from "react";\nfunction App(){if (ok) { useState(0); } return <div dangerouslySetInnerHTML={{__html: html}}/>;}',
    'import {useState} from "react";\nfunction App(){useState(0); return <div/>;}\n// dangerouslySetInnerHTML',
    ["react-conditional-hook", "react-raw-html"],
  ],
  [
    224,
    { "package.json": pkg("next") },
    "app/page.tsx",
    '"use client";\nimport {useRouter} from "next/router";\nimport {headers} from "next/headers";\nexport function getStaticProps(){return {props:{}};}',
    'import {useRouter} from "next/navigation";\nexport default function Page(){return null;}',
    [
      "next-app-router-import",
      "next-client-server-import",
      "next-pages-data-hook",
    ],
  ],
  [
    225,
    { "package.json": pkg("vue") },
    "App.vue",
    '<template>\n<div v-for="item in items" v-if="ok" v-html="item"></div>\n</template>',
    '<template><div v-for="item in items" :key="item.id">{{item.name}}</div><!-- v-html --></template>',
    ["vue-for-if", "vue-unkeyed-list", "vue-raw-html"],
  ],
  [
    226,
    { "package.json": pkg("@angular/core") },
    "app.ts",
    'import {Component} from "@angular/core";\n@Component({template: "x", templateUrl: "./missing.html"})\nclass App {}',
    'import {Component} from "@angular/core";\n@Component({template: "x"})\nclass App {}',
    ["angular-template-conflict", "angular-missing-resource"],
  ],
  [
    227,
    { "package.json": pkg("svelte") },
    "App.svelte",
    "<script>let items=[];</script>\n{#each items as item}{@html item}{/each}",
    "<script>let items=[];</script>\n{#each items as item (item.id)}{item.name}{/each}",
    ["svelte-unkeyed-each", "svelte-raw-html"],
  ],
  [
    228,
    {
      "package.json": JSON.stringify({
        type: "module",
        engines: { node: ">=20" },
      }),
    },
    "index.js",
    'import fs from "node:fs";\nconst x = require("fs");\nmodule.exports = x;',
    'import fs from "node:fs";\nexport default fs;\n// require("foo")',
    ["node-esm-require", "node-esm-module-exports"],
  ],
  [
    229,
    { "package.json": pkg("express") },
    "app.js",
    'import express from "express";\nconst app=express();\napp.get("/x", handler);\napp.get("/x", other);\napp.post("/empty");',
    'import express from "express";\nconst app=express();\napp.get("/x", handler);\napp.post("/x", other);',
    ["express-duplicate-route", "express-route-no-handler"],
  ],
  [
    230,
    { "package.json": pkg("@nestjs/core") },
    "app.ts",
    'import {Controller, Get, Module} from "@nestjs/common";\n@Controller("x") class App { @Get("a") one(){} @Get("a") two(){} }\n@Module({controllers:[App, App]}) class AppModule {}',
    'import {Controller, Get, Post, Module} from "@nestjs/common";\n@Controller("x") class App { @Get("a") one(){} @Post("a") two(){} }\n@Module({controllers:[App]}) class AppModule {}',
    ["nest-duplicate-route", "nest-duplicate-module-entry"],
  ],
  [
    231,
    { "requirements.txt": "Django>=5\n" },
    "settings.py",
    'DEBUG = True\nALLOWED_HOSTS = ["*"]\nfrom django.urls import path\nurlpatterns = [path("x", a), path("x", b)]',
    'DEBUG = False\nALLOWED_HOSTS = ["example.invalid"]\nfrom django.urls import path\nurlpatterns = [path("x", a), path("y", b)]',
    ["django-debug-enabled", "django-wildcard-hosts", "django-duplicate-url"],
  ],
  [
    232,
    { "requirements.txt": "Flask>=3\n" },
    "app.py",
    'from flask import Flask\napp = Flask(__name__)\n@app.route("/x")\ndef x(): pass\n@app.get("/x")\ndef y(): pass\napp.run(debug=True)',
    'from flask import Flask\napp = Flask(__name__)\n@app.route("/x")\ndef x(): pass\n@app.post("/x")\ndef y(): pass\napp.run(debug=False)',
    ["flask-duplicate-route", "flask-debug-enabled"],
  ],
  [
    233,
    {
      "composer.json": JSON.stringify({
        require: { "laravel/framework": "^12" },
      }),
    },
    "routes/web.php",
    "<?php\nuse Illuminate\\Support\\Facades\\Route;\nRoute::get('/x', 'a');\nRoute::get('/x', 'b');",
    "<?php\nuse Illuminate\\Support\\Facades\\Route;\nRoute::get('/x', 'a');\nRoute::post('/x', 'b');",
    ["laravel-duplicate-route"],
  ],
  [
    234,
    {
      "pom.xml":
        "<project><dependencies><dependency><groupId>org.springframework.boot</groupId></dependency></dependencies></project>",
    },
    "src/App.java",
    'import org.springframework.web.bind.annotation.*;\n@RestController class App {\n@GetMapping("/x") void a(){}\n@GetMapping("/x") void b(){}\n}',
    'import org.springframework.web.bind.annotation.*;\n@RestController class App {\n@GetMapping("/x") void a(){}\n@PostMapping("/x") void b(){}\n}',
    ["spring-duplicate-mapping"],
  ],
  [
    235,
    {
      "App.csproj":
        '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
    },
    "Program.cs",
    'var builder = WebApplication.CreateBuilder(args);\nvar app = builder.Build();\napp.MapGet("/x", () => "a");\napp.MapGet("/x", () => "b");',
    'var builder = WebApplication.CreateBuilder(args);\nvar app = builder.Build();\napp.MapGet("/x", () => "a");\napp.MapPost("/x", () => "b");',
    ["dotnet-duplicate-route"],
  ],
  [
    236,
    { "Cargo.toml": '[package]\nname="app"\nversion="0.1.0"\n' },
    "src/main.rs",
    "mod missing;\nfn main() {}",
    '#[cfg(feature = "optional")]\nmod missing;\nfn main() {}',
    ["cargo-missing-module"],
  ],
  [
    237,
    { "go.mod": "module example.invalid/app\n", "a.go": "package app\n" },
    "b.go",
    "package other\n",
    "package app\n",
    ["go-mixed-package-names"],
  ],
  [
    238,
    {},
    "CMakeLists.txt",
    "project(app)\nadd_subdirectory(missing)\nadd_library(foo STATIC x.c)\nadd_executable(foo y.c)\n",
    "project(app)\n# add_subdirectory(missing)\nif(FALSE)\nadd_subdirectory(missing)\nendif()\nadd_library(foo STATIC x.c)\nadd_executable(bar y.c)\n",
    ["cmake-missing-subdirectory", "cmake-duplicate-target"],
  ],
];

async function withFiles(files, callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-framework-"));
  try {
    for (const [file, source] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await fs.writeFile(path.join(root, file), source);
    }
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function inspect(root, files) {
  const frameworks = await detectProjectFrameworks({ root, files });
  return analyzeProjectFrameworks({ root, files, frameworks });
}

for (const [id, manifest, file, bad, good, rules] of cases) {
  test(`#${id} positive and negative framework inspections`, async () => {
    const files = { ...manifest, [file]: bad };
    await withFiles(files, async (root) => {
      const first = await inspect(root, Object.keys(files));
      const own = first.findings.filter((f) => f.frameworkId === id);
      assert.deepEqual(
        [...new Set(own.map((f) => f.ruleId))].sort(),
        [...rules].sort(),
        JSON.stringify(first.projects),
      );
      assert.ok(
        own.every(
          (f) =>
            f.reviewOnly &&
            f.line > 0 &&
            f.column > 0 &&
            ["review", "high"].includes(f.confidence),
        ),
      );
      const project = first.projects.find((p) => p.id === id);
      assert.equal(project.confidence, "corroborated");
      assert.ok(project.evidence.some((e) => e.filePath === file));
      assert.equal(project.skippedFiles, 0);
      assert.deepEqual(
        first,
        await inspect(root, Object.keys(files).reverse()),
      );
      assert.equal(await fs.readFile(path.join(root, file), "utf8"), bad);
      await fs.writeFile(path.join(root, file), good);
      const second = await inspect(root, Object.keys(files));
      assert.deepEqual(
        second.findings.filter((f) => f.frameworkId === id),
        [],
      );
      assert.equal(second.projects.find((p) => p.id === id).skippedFiles, 0);
    });
  });
}

test("configuration references are literal, bounded, and review-only", async () => {
  const files = {
    "js/package.json": JSON.stringify({
      engines: { node: ">=20" },
      main: "./missing.js",
      bin: "./made.js",
    }),
    "js/made.js": "export {};",
    "angular/package.json": pkg("@angular/core"),
    "angular/angular.json": JSON.stringify({
      projects: { app: { root: "", sourceRoot: "missing" } },
    }),
    "dotnet/App.csproj":
      '<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework><TargetFrameworks>net8.0;net9.0</TargetFrameworks></PropertyGroup><ItemGroup><ProjectReference Include="missing\\App.csproj"/><ProjectReference Condition="false" Include="ignored.csproj"/></ItemGroup></Project>',
    "rust/Cargo.toml":
      '[package]\nname="app"\nversion="0.1.0"\n[lib]\npath="missing.rs"\n[dependencies]\nfoo={path="./missing"}\n',
    "go/go.mod":
      "module example.invalid/app\nreplace example.invalid/lib => ./missing\nreplace example.invalid/out => ../../../outside\n",
  };
  await withFiles(files, async (root) => {
    const result = await inspect(root, Object.keys(files));
    assert.deepEqual(
      result.findings.map((f) => f.ruleId).sort(),
      [
        "node-missing-entry",
        "angular-missing-project-directory",
        "dotnet-missing-project-reference",
        "dotnet-target-framework-conflict",
        "cargo-missing-target-path",
        "cargo-missing-path-dependency",
        "go-missing-local-replacement",
      ].sort(),
      JSON.stringify(result.projects),
    );
  });
});

test("mixed package roots isolate conflicting metadata and skip unsafe or invalid inputs", async () => {
  const files = {
    "package.json": pkg("react"),
    "App.tsx":
      'import {useState} from "react";\nfunction App(){if (ok) useState(0);}',
    "src/broken.tsx": "const = ;",
    "src/large.tsx": " ".repeat(513 * 1024),
    "nested/package.json": pkg("vue"),
    "nested/App.tsx":
      'import {useState} from "react";\nfunction App(){if (ok) useState(0);}',
    "nested/App.vue": '<template><div v-html="raw"/></template>',
    "nested/plain/package.json": "{}",
    "nested/plain/Test.vue": '<template><div v-html="raw"/></template>',
    "declared-only/package.json": pkg("svelte"),
    "src/shadow.tsx":
      'import {useState} from "react";\nfunction App(useState){if (ok) useState(0);}',
    "other/pom.xml": "<project><!-- org.springframework.boot --></project>",
  };
  await withFiles(files, async (root) => {
    const result = await inspect(root, Object.keys(files));
    assert.deepEqual(
      result.findings.map((f) => [f.filePath, f.ruleId]),
      [
        ["App.tsx", "react-conditional-hook"],
        ["nested/App.vue", "vue-raw-html"],
      ],
    );
    const react = result.projects.find((p) => p.id === 223);
    assert.equal(react.skippedFiles, 2);
    assert.equal(result.budgetLimited, true);
    assert.equal(
      result.projects.find((p) => p.id === 227).confidence,
      "metadata-only",
    );
    assert.equal(
      result.projects.some((p) => p.id === 234),
      false,
    );
    assert.equal(result.findings[0].line, 2);
    const audit = await auditProject({ root });
    assert.deepEqual(
      audit.findings.filter((f) => f.frameworkId),
      result.findings,
    );
    assert.equal(
      audit.summary.frameworkAnalysis.projectCount,
      result.projectCount,
    );
  });
});

test("PEP 621, Poetry and Pipfile metadata is scoped to dependency declarations", async () => {
  const files = {
    "a/pyproject.toml":
      '[project]\nname="a"\ndependencies=["Django>=5", "Flask[async]>=3"]\n',
    "b/pyproject.toml": '[tool.poetry.dependencies]\nDjango="^5"\n',
    "c/Pipfile": '[packages]\nflask="*"\n',
    "d/pyproject.toml":
      '[project]\ndescription="Django>=5"\n# Flask>=3\n[tool.unrelated]\nDjango="^5"\n',
  };
  await withFiles(files, async (root) => {
    const detected = await detectProjectFrameworks({
      root,
      files: Object.keys(files),
    });
    assert.deepEqual(
      detected.map((d) => [d.id, d.filePath]),
      [
        [231, "a/pyproject.toml"],
        [231, "b/pyproject.toml"],
        [232, "a/pyproject.toml"],
        [232, "c/Pipfile"],
      ],
    );
  });
});

test("framework checks never run package scripts or CMake and reject DTDs and unsafe symlink input", async () => {
  const files = {
    "package.json": pkg("react", { scripts: { build: "node run.js" } }),
    "run.js": 'import fs from "node:fs"; fs.writeFileSync("executed", "yes");',
    "CMakeLists.txt":
      'execute_process(COMMAND touch executed)\nmessage("add_subdirectory(fake)")\n#[=[add_subdirectory(fake)]=]\n',
    "App.csproj":
      '<!DOCTYPE Project SYSTEM "https://example.invalid/schema"><Project/>',
  };
  await withFiles(files, async (root) => {
    const list = Object.keys(files);
    // Windows runners may not have symlink creation permission.
    try {
      await fs.symlink(path.join(root, "run.js"), path.join(root, "link.js"));
      list.push("link.js");
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOSYS"].includes(error.code)) throw error;
    }
    const result = await inspect(root, list);
    assert.equal(result.findings.length, 0);
    assert.equal(result.projects.find((p) => p.id === 235).skippedFiles, 1);
    if (list.includes("link.js"))
      assert.equal(result.projects.find((p) => p.id === 223).skippedFiles, 1);
    await assert.rejects(fs.stat(path.join(root, "executed")), {
      code: "ENOENT",
    });
  });
});
