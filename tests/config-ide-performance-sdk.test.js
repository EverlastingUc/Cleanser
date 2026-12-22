import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import { pathToFileURL, fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { migrateConfigVersion } from "../src/config-migration.js";
import { diagnoseConfig } from "../src/config-diagnostics.js";
import { loadConfig, DEFAULT_CONFIG } from "../src/config.js";
import { editorSetup, installEditorSetup } from "../src/editor-setup.js";
import { startLanguageServer } from "../src/lsp.js";
import { analyzeProject } from "../src/analyzer.js";
import { analyzeBounded } from "../src/bounded-analysis.js";
import { buildDependencyGraph } from "../src/dependency-graph.js";
import { createScanBudget } from "../src/scan-budget.js";
import { inspectWorkspaces } from "../src/workspaces.js";
import {
  definePlugin,
  createPluginRegistry,
  runPlugin,
} from "../src/plugin-api.js";
import {
  managePacks,
  pluginFindings,
  runAdapterProject,
} from "../src/extensions.js";
import {
  scaffoldExtension,
  listExtensions,
  inspectExtension,
  sealExtension,
} from "../src/extension-sdk.js";
import {
  renderCommandReference,
  renderCommandSite,
} from "../src/command-reference.js";

const cli = new URL("../src/cli.js", import.meta.url);
const digest = (s) => createHash("sha256").update(s).digest("hex");
async function fixture(t, files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-completion-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [file, source] of Object.entries({
    ".cleanser.clns": "cleanser:\n  version: 1\n",
    ...files,
  })) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  return root;
}

test("#250 schema migration preserves comments and approvals, refuses invalid or future versions", async (t) => {
  const root = await fixture(t, {
    ".cleanser.clns":
      "# keep\ncleanser:\n  version: 0\n  enabled: false\n  approvals:\n    src.js: DECLINE\n",
  });
  const file = path.join(root, ".cleanser.clns");
  assert.deepEqual(await migrateConfigVersion({ root }), {
    file: ".cleanser.clns",
    from: 0,
    to: 1,
    changed: true,
  });
  assert.match(await fs.readFile(file, "utf8"), /# keep/);
  assert.equal(
    (await loadConfig(root, { allowDisabled: true })).approvals["src.js"],
    "DECLINE",
  );
  assert.equal((await migrateConfigVersion({ root })).changed, false);
  for (const original of [
    "cleanser:\n  version: 2\n",
    "cleanser:\n  version: 0\n  formatting:\n    indentation: 99\n",
  ]) {
    await fs.writeFile(file, original);
    await assert.rejects(migrateConfigVersion({ root }));
    assert.equal(await fs.readFile(file, "utf8"), original);
  }
});

test("#251 diagnostics provide verified typo repair for unsaved config and refuse conflicts", async (t) => {
  const root = await fixture(t);
  const text = "cleanser:\n  formating:\n    indentation: 4\n";
  const [issue] = await diagnoseConfig(root, text);
  assert.equal(text.slice(issue.start, issue.end), "formating");
  assert.equal(issue.fix.newText, "formatting");
  assert.deepEqual(
    await diagnoseConfig(
      root,
      text.slice(0, issue.start) + issue.fix.newText + text.slice(issue.end),
    ),
    [],
  );
  const [conflict] = await diagnoseConfig(
    root,
    text + "  formatting:\n    indentation: 2\n",
  );
  assert.equal(conflict.fix, undefined);
  assert.equal(
    (await diagnoseConfig(root, "cleanser: ["))[0].code,
    "config-syntax",
  );
  assert.equal(
    await fs.readFile(path.join(root, ".cleanser.clns"), "utf8"),
    "cleanser:\n  version: 1\n",
  );
});

test("#251 LSP emits config diagnostics and versioned repair edits without writing", async (t) => {
  const root = await fixture(t, {
    ".cleanser.clns": "cleanser:\n  formating:\n    indentation: 4\n",
  });
  const stdin = new PassThrough(),
    stdout = new PassThrough(),
    stderr = new PassThrough(),
    messages = [];
  const server = startLanguageServer({ stdin, stdout, stderr });
  t.after(() => server.stop());
  stdout.on("data", (chunk) => {
    const body = chunk.toString();
    messages.push(JSON.parse(body.slice(body.indexOf("\r\n\r\n") + 4)));
  });
  function send(method, params, id) {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      ...(id === undefined ? {} : { id }),
    });
    stdin.write(
      "Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body,
    );
  }
  async function wait(predicate) {
    for (let i = 0; i < 300; i++) {
      const item = messages.find(predicate);
      if (item) return item;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("LSP response missing");
  }
  send("initialize", { rootUri: pathToFileURL(root).href }, 1);
  assert.ok((await wait((m) => m.id === 1)).result);
  const file = path.join(root, ".cleanser.clns"),
    uri = pathToFileURL(file).href,
    text = await fs.readFile(file, "utf8");
  send("textDocument/didOpen", { textDocument: { uri, text, version: 4 } });
  const published = await wait(
    (m) =>
      m.method === "textDocument/publishDiagnostics" && m.params.uri === uri,
  );
  assert.equal(published.params.version, 4);
  assert.equal(published.params.diagnostics[0].code, "config-invalid");
  send(
    "textDocument/codeAction",
    {
      textDocument: { uri },
      range: published.params.diagnostics[0].range,
      context: { diagnostics: published.params.diagnostics },
    },
    2,
  );
  const actions = (await wait((m) => m.id === 2)).result;
  assert.equal(actions[0].edit.documentChanges[0].textDocument.version, 4);
  assert.equal(
    actions[0].edit.documentChanges[0].edits[0].newText,
    "formatting",
  );
  assert.equal(await fs.readFile(file, "utf8"), text);
});

test("#255 multi-layer team configuration resolves deterministic precedence, refuses cycles", async (t) => {
  const root = await fixture(t, {
    ".cleanser.clns":
      "cleanser:\n  extends: [team.clns, strict.clns]\n  formatting:\n    indentation: 3\n",
    "team.clns":
      "cleanser:\n  formatting:\n    indentation: 4\n    quote_style: single\n  analysis:\n    rules:\n      unused-import: error\n",
    "strict.clns":
      "cleanser:\n  analysis:\n    rules:\n      unused-import: warning\n      duplicate-import: error\n",
  });
  const config = await loadConfig(root);
  assert.equal(config.formatting.indentation, 3);
  assert.equal(config.formatting.quote_style, "single");
  assert.equal(config.analysis.rules["unused-import"], "warning");
  assert.equal(config.analysis.rules["duplicate-import"], "error");
  await fs.writeFile(
    path.join(root, "strict.clns"),
    "cleanser:\n  extends: .cleanser.clns\n",
  );
  await assert.rejects(loadConfig(root), /cycle/);
});

test("CLI schema migration, diagnostics and team config export are executable", async (t) => {
  const root = await fixture(t, {
    ".cleanser.clns":
      "cleanser:\n  version: 0\n  approvals:\n    a.js: DECLINE\n",
  });
  const run = (...args) =>
    promisify(execFile)(process.execPath, [fileURLToPath(cli), ...args], {
      cwd: root,
    });
  assert.equal(
    JSON.parse((await run("config", "migrate", "--to-version=1")).stdout)
      .changed,
    true,
  );
  assert.deepEqual(JSON.parse((await run("config", "diagnose")).stdout), []);
  const shared = JSON.parse((await run("config", "share")).stdout);
  assert.equal(shared.cleanser.version, 1);
  assert.equal(shared.cleanser.approvals, undefined);
  assert.equal(shared.cleanser.safety, undefined);
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  enabled: false\n",
  );
  assert.equal(
    JSON.parse((await run("config", "share")).stdout).cleanser.enabled,
    undefined,
  );
});

test("#290–292 setup generates valid editor launch settings with escaped paths", async () => {
  const cliPath = path.join(os.tmpdir(), 'with space "quoted"', "cli.js");
  const opts = { node: process.execPath, entry: cliPath };
  const jet = JSON.parse(editorSetup("jetbrains", opts).content);
  assert.deepEqual(jet.arguments, [cliPath, "lsp"]);
  assert.ok(jet.filePatterns.includes("*.tsx"));
  const sublime = JSON.parse(editorSetup("sublime", opts).content);
  assert.deepEqual(sublime.cleanser.command, [
    process.execPath,
    cliPath,
    "lsp",
  ]);
  const nvim = editorSetup("neovim", opts).content;
  createRequire(import.meta.url)("luaparse").parse(nvim);
  assert.match(nvim, /vim\.lsp\.enable\("cleanser"\)/);
  assert.throws(() => editorSetup("unknown", opts), /Expected/);
});

test("generated editor snippets install exclusively without overwriting existing settings", async (t) => {
  const root = await fixture(t);
  const installed = await installEditorSetup("neovim", root);
  const original = await fs.readFile(installed.file, "utf8");
  assert.match(original, /vim\.lsp\.config/);
  await assert.rejects(installEditorSetup("neovim", root), /EEXIST/);
  assert.equal(await fs.readFile(installed.file, "utf8"), original);
  const sublime = await installEditorSetup("sublime", root);
  assert.equal(
    JSON.parse(await fs.readFile(sublime.file, "utf8")).cleanser.enabled,
    true,
  );
  await assert.rejects(
    installEditorSetup("jetbrains", root),
    /Connection Manager/,
  );
});

test("#307 #308 incremental graph references persist and invalidate on content and path changes", async (t) => {
  const root = await fixture(t, {
    "a.js": 'import "./b.js";\n',
    "b.js": 'import "./a.js";\n',
  });
  const config = await loadConfig(root);
  await analyzeProject({ root, config, changedFiles: ["a.js"], cache: true });
  const cache = path.join(root, ".cleanser-cache", "references.json");
  const previous = JSON.parse(await fs.readFile(cache, "utf8"));
  assert.equal(previous.findings.length, 2);
  await fs.writeFile(path.join(root, "b.js"), 'import "./missing.js";\n');
  const graph = await buildDependencyGraph({ root, config, cache: true });
  assert.equal(graph.cycles.length, 0);
  assert.equal(graph.brokenImports[0].sourcePath, "b.js");
  const next = JSON.parse(await fs.readFile(cache, "utf8"));
  assert.equal(
    next.findings.find((e) => e.path === "a.js").digest,
    previous.findings.find((e) => e.path === "a.js").digest,
  );
  assert.notEqual(
    next.findings.find((e) => e.path === "b.js").digest,
    previous.findings.find((e) => e.path === "b.js").digest,
  );
  await fs.writeFile(path.join(root, "missing.js"), "export {};");
  assert.equal(
    (await buildDependencyGraph({ root, config, cache: true })).brokenImports
      .length,
    0,
  );
  await fs.writeFile(cache, "broken");
  assert.deepEqual(
    await buildDependencyGraph({ root, config, cache: true }),
    await buildDependencyGraph({ root, config }),
  );
});

test("#310 #311 bounded scanning traverses long dependency chains and streams deterministic findings", async (t) => {
  const files = {};
  for (let i = 0; i < 120; i++)
    files["f" + i + ".js"] =
      i === 119 ? 'import "./f0.js";' : 'import "./f' + (i + 1) + '.js";';
  const root = await fixture(t, files);
  const config = await loadConfig(root);
  const graph = await buildDependencyGraph({ root, config });
  assert.equal(graph.cycles[0].length, 120);
  const changedFiles = ["f0.js", "f1.js"];
  const collected = [];
  await analyzeProject({
    root,
    config,
    changedFiles,
    onFinding: (item) => {
      collected.push(item);
    },
  });
  assert.deepEqual(
    collected,
    await analyzeProject({ root, config, changedFiles }),
  );
});

test("#313 workspace scans honor package configurations and isolate nested workspace findings", async (t) => {
  const root = await fixture(t, {
    "package.json": JSON.stringify({
      workspaces: ["packages/*", "packages/*/nested"],
    }),
    "packages/a/package.json": '{"name":"a"}',
    "packages/a/.cleanser.clns":
      "cleanser:\n  analysis:\n    rules:\n      hardcoded-password: off\n",
    "packages/a/a.js": 'const password = "secret1234";',
    "packages/a/nested/package.json": '{"name":"nested"}',
    "packages/a/nested/.cleanser.clns": "cleanser:\n  version: 1\n",
    "packages/a/nested/b.js": 'const password = "secret1234";',
    "packages/b/package.json": '{"name":"b"}',
  });
  const projects = await inspectWorkspaces(root, "analyze");
  assert.equal(projects.length, 3);
  assert.equal(projects[0].status, "checked");
  assert.ok(
    !projects[0].findings.some(
      (f) =>
        f.filePath.startsWith("nested/") || f.ruleId === "hardcoded-password",
    ),
  );
  assert.ok(
    projects[1].findings.some((f) => f.ruleId === "hardcoded-password"),
  );
  assert.equal(projects[2].status, "skipped");
  const audit = await inspectWorkspaces(root, "audit");
  assert.equal(audit[0].status, "checked");
  assert.ok(!audit[0].findings.some((f) => f.filePath.startsWith("nested/")));
});

test("#316 resource budgets refuse excessive sources and terminate cancelled workers", async (t) => {
  const root = await fixture(t, {
    "a.js": "export const a=1;",
    "b.js": "export const b=1;",
  });
  const config = await loadConfig(root);
  await assert.rejects(
    analyzeProject({
      root,
      config: {
        ...config,
        analysis: { ...config.analysis, limits: { max_files: 1 } },
      },
    }),
    /resource limit.*files/i,
  );
  await assert.rejects(
    analyzeProject({
      root,
      config: {
        ...config,
        analysis: { ...config.analysis, limits: { max_file_bytes: 1 } },
      },
    }),
    /resource limit.*bytes/i,
  );
  const budget = createScanBudget({
    ...config,
    analysis: { limits: { max_findings: 1 } },
  });
  budget.finding();
  assert.throws(() => budget.finding(), /findings/);
  const controller = new AbortController();
  const promise = analyzeBounded({ root, config, signal: controller.signal });
  controller.abort();
  await assert.rejects(promise, /cancelled/);
  assert.deepEqual(
    await analyzeBounded({ root, config }),
    await analyzeProject({ root, config }),
  );
  const timeLimited = { ...config, analysis: { limits: { max_time_ms: 1 } } };
  await assert.rejects(
    analyzeBounded({ root, config: timeLimited }),
    /time limit/,
  );
});

test("#329 #330 registry validates API compatibility and unique custom rules", () => {
  const plugin = definePlugin({
    name: "sample",
    apiVersion: 1,
    version: "2.0.0",
    rules: [
      { id: "rule", description: "Rule", check: () => [{ message: "review" }] },
    ],
  });
  assert.equal(createPluginRegistry([plugin]).resolve("sample"), plugin);
  assert.throws(() => createPluginRegistry([plugin, plugin]), /Duplicate/);
  assert.throws(
    () => definePlugin({ ...plugin, apiVersion: 2 }),
    /API version/,
  );
  assert.equal(
    runPlugin(plugin, { source: "", filePath: "a.js" })[0].ruleId,
    "custom/sample/rule",
  );
});

test("#331 manifest rejects incompatible dependency versions before executing module", async (t) => {
  const source =
    'import fs from "node:fs";fs.writeFileSync(new URL("./ran",import.meta.url),"yes");export default {name:"sample",apiVersion:1,version:"1.0.0",dependencies:["sample-dep"],dependencyVersions:{"sample-dep":"1.0.0"},rules:[{id:"rule",description:"Rule",check:()=>[]}]}';
  const metadata = {
    kind: "plugin",
    apiVersion: 1,
    version: "1.0.0",
    entry: "plugin.mjs",
    dependencies: ["sample-dep"],
    dependencyVersions: { "sample-dep": "1.0.0" },
    sha256: digest(source),
  };
  const root = await fixture(t, {
    "package.json": '{"dependencies":{"sample-dep":"1.0.0"}}',
    "node_modules/sample-dep/package.json":
      '{"name":"sample-dep","version":"2.0.0","main":"index.js"}',
    "node_modules/sample-dep/index.js": "module.exports={};",
    "plugin.mjs": source,
    "plugin.json": JSON.stringify(metadata),
    "a.js": "export {};",
  });
  const config = await loadConfig(root);
  await assert.rejects(
    pluginFindings(root, config, "plugin.json"),
    /version mismatch/,
  );
  await assert.rejects(fs.stat(path.join(root, "ran")), { code: "ENOENT" });
  await fs.writeFile(
    path.join(root, "node_modules/sample-dep/package.json"),
    '{"name":"sample-dep","version":"1.0.0","main":"index.js"}',
  );
  await pluginFindings(root, config, "plugin.json");
  assert.equal(await fs.readFile(path.join(root, "ran"), "utf8"), "yes");
});

test("#332 #335 publish and import shared declarative packs with integrity and exclusive install", async (t) => {
  const root = await fixture(t, {
    ".cleanser.clns":
      "cleanser:\n  analysis:\n    rules:\n      unused-import: error\n",
  });
  const pack = await managePacks(["publish", "team", "2.0.0"], root);
  const file = path.join(root, "team.json");
  await fs.writeFile(file, JSON.stringify(pack));
  assert.deepEqual(await managePacks(["inspect", "team.json"], root), pack);
  const installed = await managePacks(["import", "team.json"], root);
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  extends: " + installed.file + "\n",
  );
  assert.equal(
    (await loadConfig(root)).analysis.rules["unused-import"],
    "error",
  );
  await assert.rejects(managePacks(["import", "team.json"], root), /EEXIST/);
  pack.rules["unused-import"] = "off";
  await fs.writeFile(file, JSON.stringify(pack));
  await assert.rejects(managePacks(["import", "team.json"], root), /integrity/);
});

test("#333 project adapter previews and writes only approved files using history, refuses non-idempotent output", async (t) => {
  const root = await fixture(t, {
    ".cleanser.clns":
      'cleanser:\n  files:\n    include: ["**/*.kv"]\n  approvals:\n    a.kv: APPROVE\n    b.kv: DECLINE\n',
    "a.kv": "a=1  ",
    "b.kv": "b=2  ",
    "format.mjs":
      'export default {id:"kv",extensions:[".kv"],format:s=>s.trimEnd(),verify:(a,b)=>a.trimEnd()===b}',
  });
  assert.equal(
    (await runAdapterProject(root, "format.mjs")).filter(
      (f) => f.status === "changed",
    ).length,
    2,
  );
  assert.equal(await fs.readFile(path.join(root, "a.kv"), "utf8"), "a=1  ");
  const result = await runAdapterProject(root, "format.mjs", { apply: true });
  assert.equal(result.filter((f) => f.status === "cleaned").length, 1);
  assert.equal(await fs.readFile(path.join(root, "a.kv"), "utf8"), "a=1");
  assert.equal(await fs.readFile(path.join(root, "b.kv"), "utf8"), "b=2  ");
  assert.ok(
    (await fs.readdir(path.join(root, ".cleanser-history"))).length > 0,
  );
  await fs.writeFile(
    path.join(root, "bad.mjs"),
    'export default {id:"bad",extensions:[".kv"],format:s=>s+"x",verify:()=>true}',
  );
  await assert.rejects(
    runAdapterProject(root, "bad.mjs", { apply: true }),
    /non-idempotent/,
  );
  assert.equal(await fs.readFile(path.join(root, "a.kv"), "utf8"), "a=1");
});

test("#336 standalone documentation covers every advertised command and is deterministic", () => {
  const reference = renderCommandReference();
  for (const command of [
    "editor",
    "workspace",
    "extension",
    "adapter",
    "baseline",
    "recover",
    "packs",
    "config",
  ])
    assert.ok(reference.sections.some((s) => s.command === command));
  assert.equal(renderCommandSite(), renderCommandSite());
  assert.match(renderCommandSite(), /Command index/);
});

test("#340 SDK scaffolds inspectable trusted modules and refuses overwrite/tampering", async (t) => {
  const root = await fixture(t, { "a.js": "// REVIEW\n" });
  const created = await scaffoldExtension(root, "plugin", "sample");
  assert.equal((await listExtensions(root))[0].integrity, true);
  assert.ok(
    (await pluginFindings(root, await loadConfig(root), created.manifest)).some(
      (f) => f.ruleId === "custom/sample/review-marker",
    ),
  );
  await assert.rejects(scaffoldExtension(root, "plugin", "sample"), /EEXIST/);
  await fs.appendFile(path.join(root, created.entry), "// change\n");
  assert.equal(
    (await inspectExtension(root, created.manifest)).integrity,
    false,
  );
  await assert.rejects(
    pluginFindings(root, await loadConfig(root), created.manifest),
    /integrity/,
  );
  await sealExtension(root, created.manifest);
  assert.equal(
    (await inspectExtension(root, created.manifest)).integrity,
    true,
  );
  const output = await promisify(execFile)(
    process.execPath,
    [fileURLToPath(cli), "--version"],
    { cwd: root },
  );
  assert.match(output.stdout, /0\.1\.0/);
});
