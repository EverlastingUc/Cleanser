import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspectComponent } from "../src/component-analysis.js";
import { analyzeProject } from "../src/analyzer.js";
import { DEFAULT_CONFIG } from "../src/config.js";

test("Svelte compiler diagnostics and raw HTML have original locations", async () => {
  const broken = await inspectComponent(
    "<script>let a = ;</script>",
    "App.svelte",
  );
  assert.ok(
    broken.some(
      (f) => f.ruleId === "component-compiler" && f.severity === "error",
    ),
  );
  const source = "<img src='x' />\n{@html content}";
  const findings = await inspectComponent(source, "App.svelte");
  assert.ok(
    findings.some(
      (f) => f.ruleId === "component-compiler" && f.severity === "warning",
    ),
  );
  const raw = findings.find((f) => f.ruleId === "component-raw-html");
  assert.equal(raw.line, 2);
  assert.equal(source.slice(raw.start, raw.end), "{@html content}");
  assert.deepEqual(await inspectComponent("<p>Hello</p>", "App.svelte"), []);
});

test("Astro checks TypeScript frontmatter and reviews directives structurally", async () => {
  const source =
    "---\nconst x: number = ;\n---\n<div client:load set:html={x} />";
  const findings = await inspectComponent(source, "Page.astro");
  const error = findings.find((f) => f.ruleId === "component-compiler");
  assert.equal(error.severity, "error");
  assert.equal(error.line, 2);
  assert.ok(
    findings.some((f) => f.ruleId === "component-hydration" && f.line === 4),
  );
  assert.ok(
    findings.some((f) => f.ruleId === "component-raw-html" && f.line === 4),
  );
  assert.deepEqual(
    await inspectComponent(
      "---\nconst x: number = 1;\n---\n<Widget client:load />",
      "Page.astro",
    ),
    [],
  );
  const duplicate = await inspectComponent(
    "<Widget client:load client:idle />",
    "Page.astro",
  );
  assert.ok(duplicate.some((f) => f.ruleId === "component-hydration"));
  assert.deepEqual(
    await inspectComponent("<!-- set:html client:load -->", "Page.astro"),
    [],
  );
});

test("component findings integrate with project overrides and never write source", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-components-"));
  try {
    const file = path.join(root, "Page.astro");
    const source = "<div set:html={content} />";
    await fs.writeFile(file, source);
    const findings = await analyzeProject({ root, config: DEFAULT_CONFIG });
    assert.ok(
      findings.some(
        (f) => f.ruleId === "component-raw-html" && f.filePath === "Page.astro",
      ),
    );
    const config = structuredClone(DEFAULT_CONFIG);
    config.analysis.rules["component-raw-html"] = "off";
    assert.equal(
      (await analyzeProject({ root, config })).some(
        (f) => f.ruleId === "component-raw-html",
      ),
      false,
    );
    const overrides = new Map([[file, "<div client:load />"]]);
    const unsaved = await analyzeProject({
      root,
      config: DEFAULT_CONFIG,
      sourceOverrides: overrides,
    });
    assert.ok(unsaved.some((f) => f.ruleId === "component-hydration"));
    assert.equal(await fs.readFile(file, "utf8"), source);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("oversized components fail closed", async () => {
  const findings = await inspectComponent(
    "x".repeat(2 * 1024 * 1024 + 1),
    "App.svelte",
  );
  assert.equal(findings[0].ruleId, "analysis-limit");
});

test("Astro byte offsets map to UTF-16 editor positions", async () => {
  const source = "<p>😀é</p>\r\n<div set:html={content} />";
  const raw = (await inspectComponent(source, "Page.astro")).find(
    (f) => f.ruleId === "component-raw-html",
  );
  assert.equal(raw.start, source.indexOf("set:html"));
  assert.equal(raw.line, 2);
  assert.equal(raw.column, 6);
});
