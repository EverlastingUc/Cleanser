import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  inspectData,
  DATA_MAX_BYTES,
  compareXmlContent,
} from "../src/data-analysis.js";
import { analyzeProject } from "../src/analyzer.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { compareAstEquivalence, formatSource } from "../src/cleaner.js";

test("TOML accepts tables, arrays, inline tables, dates, numbers and multiline strings", async () => {
  const source = `# Settings
title = """A
B"""
literal = '''C
D'''
enabled = true
count = 42
ratio = 1.25
date = 2026-12-20T12:30:00Z
values = [1, 2, 3]
point = { x = 1, y = 2 }
[server.tls]
enabled = false
[[workers]]
name = "one"
[[workers]]
name = "two"
`;
  assert.deepEqual(await inspectData(source, "config.toml"), []);
  const formatted = await formatSource(source, "config.toml", DEFAULT_CONFIG);
  assert.equal(
    await formatSource(formatted, "config.toml", DEFAULT_CONFIG),
    formatted,
  );
  assert.equal(
    (
      await compareAstEquivalence(
        source,
        formatted,
        "config.toml",
        DEFAULT_CONFIG,
      )
    ).equivalent,
    true,
  );
});

test("TOML reports invalid syntax and duplicate keys with locations", async () => {
  const duplicate = await inspectData("a = 1\r\na = 2\r\n", "config.toml");
  assert.equal(duplicate[0].ruleId, "toml-duplicate-key");
  assert.equal(duplicate[0].line, 2);
  assert.equal(duplicate[0].column, 1);
  for (const source of [
    "a = [",
    "a = { x = 1, x = 2 }",
    'x = "\\q"',
    "[a]\nx=1\n[a]\ny=2",
  ]) {
    assert.ok((await inspectData(source, "config.toml")).length, source);
    await assert.rejects(formatSource(source, "config.toml", DEFAULT_CONFIG));
  }
});

test("XML validates namespaces, entities, mixed content and SVG without resolving resources", async () => {
  const source =
    '<?xml version="1.0"?><p:root xmlns:p="urn:test" p:id="a&amp;b">Hello <p:b>world</p:b><![CDATA[<raw>]]><!-- note --><?test ok?></p:root>';
  assert.deepEqual(await inspectData(source, "file.xml"), []);
  assert.deepEqual(
    await inspectData(
      '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>',
      "file.svg",
    ),
    [],
  );
  assert.equal(
    compareXmlContent(
      "<a>hello <b/> world</a>",
      "<a>hello<b/> world</a>",
      "a.xml",
    ).equivalent,
    false,
  );
  assert.equal(
    compareXmlContent('<a x="&amp;"/>', '<a x="&amp;"></a>', "a.xml")
      .equivalent,
    true,
  );
});

test("XML rejects malformed, unsafe and excessively nested documents", async () => {
  for (const source of [
    "<a><b></a>",
    "<a>",
    "<a/><b/>",
    "<p:a/>",
    "<a>]]></a>",
    '<a><?xml version="1.0"?></a>',
    '<?xml version="2.0"?><a/>',
    '<a:b:c xmlns:a="u"/>',
    '<a xmlns:p=""/>',
    '<a x="1" x="2"/>',
    '<a xmlns:p="u" xmlns:q="u" p:x="1" q:x="2"/>',
    '<a x="<"/>',
    "<a>&unknown;</a>",
    "<a>\u0001</a>",
    '<!DOCTYPE a SYSTEM "https://example.invalid/evil"><a/>',
    '<!DOCTYPE a [<!ENTITY x "hello">]><a>&x;</a>',
    "<a>".repeat(257) + "</a>".repeat(257),
  ]) {
    const findings = await inspectData(source, "file.xml");
    assert.equal(findings[0]?.ruleId, "syntax-error", source);
    await assert.rejects(formatSource(source, "file.xml", DEFAULT_CONFIG));
  }
  assert.equal(
    (await inspectData(" ".repeat(DATA_MAX_BYTES + 1), "file.xml"))[0].ruleId,
    "analysis-limit",
  );
});

test("XML formatting is stable and refuses content-changing comparisons", async () => {
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg"><text>Hello world</text></svg>';
  const formatted = await formatSource(source, "image.svg", DEFAULT_CONFIG);
  assert.equal(
    await formatSource(formatted, "image.svg", DEFAULT_CONFIG),
    formatted,
  );
  assert.equal(
    (
      await compareAstEquivalence(
        source,
        formatted,
        "image.svg",
        DEFAULT_CONFIG,
      )
    ).equivalent,
    true,
  );
});

test("project analysis uses editor overrides and honors rule settings", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-data-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "settings.toml");
  await fs.writeFile(file, "a=1\n");
  await fs.writeFile(path.join(root, "bad.xml"), "<a>");
  const sourceOverrides = new Map([[file, "a=1\na=2\n"]]);
  const findings = await analyzeProject({
    root,
    config: DEFAULT_CONFIG,
    sourceOverrides,
  });
  assert.ok(
    findings.some(
      (f) =>
        f.filePath === "settings.toml" && f.ruleId === "toml-duplicate-key",
    ),
  );
  assert.ok(
    findings.some(
      (f) => f.filePath === "bad.xml" && f.ruleId === "syntax-error",
    ),
  );
  const config = {
    ...DEFAULT_CONFIG,
    analysis: {
      preset: "recommended",
      rules: { "toml-duplicate-key": "off", "syntax-error": "off" },
    },
  };
  assert.deepEqual(await analyzeProject({ root, config, sourceOverrides }), []);
  assert.equal(await fs.readFile(file, "utf8"), "a=1\n");
});

test("TOML Unicode locations use UTF-16 editor offsets", async () => {
  const source = 'a = { "😀" = 1, x = 1, x = 2 }';
  const [diagnostic] = await inspectData(source, "sample.toml");
  assert.equal(diagnostic.start, source.indexOf("x = 2"));
  assert.equal(source.slice(diagnostic.start, diagnostic.end), "x");
});

test("XML entity names are case sensitive outside literal markup", async () => {
  for (const source of ["<a>&AMP;</a>", '<a x="&AMP;"/>', "<a>&#X41;</a>"]) {
    assert.equal(
      (await inspectData(source, "sample.xml"))[0].ruleId,
      "syntax-error",
    );
  }
  const valid =
    "<a>&amp;&#x41;<![CDATA[&AMP;]]><!-- &AMP; --><?test &AMP;?></a>";
  assert.deepEqual(await inspectData(valid, "sample.xml"), []);
});
