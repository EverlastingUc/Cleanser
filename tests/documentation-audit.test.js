import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { auditMarkdownDocuments } from "../src/documentation-audit.js";

test("validates local Markdown links, heading references, and heading levels", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-docs-"));
  try {
    await fs.writeFile(path.join(root, "guide.md"), "# Start\n\n## Setup\n");
    await fs.writeFile(
      path.join(root, "README.md"),
      [
        "# Project",
        "### Skipped level",
        "[missing page](./missing.md)",
        "[missing heading](guide.md#not-here)",
        "[valid heading](guide.md#setup)",
        "[external](https://example.invalid)",
      ].join("\n"),
    );

    const result = await auditMarkdownDocuments({
      root,
      files: ["README.md", "guide.md"],
    });
    assert.deepEqual(
      result.findings.map((finding) => finding.ruleId),
      [
        "markdown-heading-level",
        "broken-document-link",
        "broken-document-reference",
      ],
    );
    assert.deepEqual(result.summary, {
      documentCount: 2,
      headingCount: 4,
      localLinkCount: 3,
      linkedDocumentCount: 1,
      unlinkedDocumentCount: 1,
    });
    assert.ok(result.findings.every((finding) => finding.line > 0));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("recognizes Setext headings and ignores headings inside fenced code", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-docs-"));
  try {
    const source = [
      "Title",
      "=====",
      "#### Skipped level",
      "~~~md",
      "# not a heading",
      "~~~",
      "Section",
      "-------",
    ].join("\n");
    await fs.writeFile(path.join(root, "guide.md"), source);

    const result = await auditMarkdownDocuments({
      root,
      files: ["guide.md"],
    });
    assert.equal(result.summary.headingCount, 3);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].ruleId, "markdown-heading-level");
    assert.equal(result.findings[0].line, 3);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("ignores examples in code and validates reference definitions and CRLF locations", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-links-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "README.md"),
    [
      "# Guide",
      "`[example](missing.md)`",
      "```md",
      "[example](missing.md)",
      "```",
      "[reference]: ./absent.md",
      "[valid](#guide)",
    ].join("\r\n"),
  );
  const report = await auditMarkdownDocuments({ root, files: ["README.md"] });
  assert.equal(report.summary.localLinkCount, 2);
  assert.deepEqual(
    report.findings.map((f) => [f.ruleId, f.line]),
    [["broken-document-link", 6]],
  );
});

test("documentation coverage counts distinct cross-document links and excludes self links", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-doc-coverage-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "a.md"),
    "# A\n[Self](#a) [B](b.md) [Again](b.md) [Missing](missing.md)",
  );
  await fs.writeFile(path.join(root, "b.md"), "# B");
  await fs.writeFile(path.join(root, "c.md"), "# C");
  const { summary } = await auditMarkdownDocuments({
    root,
    files: ["a.md", "b.md", "c.md"],
  });
  assert.equal(summary.linkedDocumentCount, 1);
  assert.equal(summary.unlinkedDocumentCount, 2);
});

test("resolves full, collapsed, shortcut and image references in source order", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-references-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "guide.md"), "# Setup\n");
  await fs.writeFile(
    path.join(root, "README.md"),
    [
      "# Guide",
      "[Full][Some   Label] [some label][] [SOME LABEL]",
      "[Missing anchor][bad] ![Missing image][asset]",
      "[Plain text] [undefined][unknown]",
      "",
      "[some label]: guide.md#setup",
      "[SOME LABEL]: missing.md",
      "[bad]: guide.md#missing",
      "[asset]: absent.png",
      "[unused]: still-missing.md",
      "[external]: https://example.invalid",
      "",
      "[Remote][external]",
    ].join("\r\n"),
  );
  const { findings, summary } = await auditMarkdownDocuments({
    root,
    files: ["README.md", "guide.md"],
  });
  assert.deepEqual(
    findings.map(({ ruleId, line, column }) => [ruleId, line, column]),
    [
      ["broken-document-reference", 3, 1],
      ["broken-document-link", 3, 23],
      ["broken-document-link", 10, 1],
    ],
  );
  assert.equal(summary.localLinkCount, 6);
  assert.equal(summary.linkedDocumentCount, 1);
});

test("handles escaped and nested destinations and ignores code and escaped link syntax", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-escaped-links-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "guide (v2).md"), "# Start\n");
  await fs.writeFile(path.join(root, "guide(v2).md"), "# Start\n");
  await fs.writeFile(
    path.join(root, "README.md"),
    [
      "# Project",
      String.raw`[a \] label](guide\(v2\).md#start)`,
      "[nested](guide(v2).md#start)",
      "[angle](<guide (v2).md#start>)",
      String.raw`\[escaped](missing.md)`,
      "`[inline code](missing.md)`",
      "",
      "    [indented code](missing.md)",
      "",
      "```md",
      "[fenced](missing.md)",
      "[fake]: missing.md",
      "```",
      "",
      "[multiline",
      "label](guide(v2).md#absent)",
    ].join("\n"),
  );
  const { findings, summary } = await auditMarkdownDocuments({
    root,
    files: ["README.md", "guide (v2).md", "guide(v2).md"],
  });
  assert.deepEqual(
    findings.map(({ ruleId, line, column }) => [ruleId, line, column]),
    [["broken-document-reference", 15, 1]],
  );
  assert.equal(summary.localLinkCount, 4);
  assert.equal(summary.linkedDocumentCount, 2);
});

test("splits URL delimiters before decoding and rejects malformed encodings and out-of-root paths", async (t) => {
  const parent = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-link-paths-"),
  );
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "project");
  await fs.mkdir(root);
  await fs.writeFile(path.join(parent, "outside.md"), "# Outside\n");
  await fs.writeFile(path.join(root, "guide #1.md"), "# Setup Here\n");
  await fs.writeFile(
    path.join(root, "README.md"),
    [
      "# Project",
      "[encoded](guide%20%231.md#setup%2Dhere)",
      "[query](guide%20%231.md?cache=%23x#setup-here)",
      "[missing anchor](guide%20%231.md#absent)",
      "[literal parent](../outside.md)",
      "[encoded parent](%2e%2e%2foutside.md)",
      "[malformed](invalid%ZZ.md)",
      "[null](invalid%00.md)",
      "[remote](https://example.invalid/invalid%ZZ.md)",
      "[protocol relative](//example.invalid/absent.md)",
    ].join("\n"),
  );
  const { findings, summary } = await auditMarkdownDocuments({
    root,
    files: ["README.md", "guide #1.md"],
  });
  assert.deepEqual(
    findings.map(({ ruleId, line }) => [ruleId, line]),
    [
      ["broken-document-reference", 4],
      ["broken-document-link", 5],
      ["broken-document-link", 6],
      ["broken-document-link", 7],
      ["broken-document-link", 8],
    ],
  );
  assert.equal(summary.localLinkCount, 7);
  assert.equal(summary.linkedDocumentCount, 1);
});

test(
  "encoded question marks remain part of a filename where supported",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "cleanser-link-query-"),
    );
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.writeFile(path.join(root, "guide?.md"), "# Heading\n");
    await fs.writeFile(
      path.join(root, "README.md"),
      "[link](guide%3F.md#heading)",
    );
    const { findings, summary } = await auditMarkdownDocuments({
      root,
      files: ["README.md", "guide?.md"],
    });
    assert.deepEqual(findings, []);
    assert.equal(summary.linkedDocumentCount, 1);
  },
);

test("does not follow symbolic links to targets outside the project", async (t) => {
  const parent = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-link-symlink-"),
  );
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "project");
  await fs.mkdir(root);
  await fs.writeFile(path.join(parent, "outside.md"), "# Outside\n");
  try {
    await fs.symlink(
      path.join(parent, "outside.md"),
      path.join(root, "linked.md"),
      "file",
    );
  } catch (error) {
    if (
      process.platform === "win32" &&
      ["EPERM", "EACCES"].includes(error.code)
    ) {
      t.skip("Windows does not grant symbolic link creation privileges");
      return;
    }
    throw error;
  }
  await fs.writeFile(
    path.join(root, "README.md"),
    "[link][ref]\n\n[ref]: linked.md",
  );
  const { findings } = await auditMarkdownDocuments({
    root,
    files: ["README.md"],
  });
  assert.deepEqual(
    findings.map(({ ruleId, line }) => [ruleId, line]),
    [["broken-document-link", 1]],
  );
});

test("duplicate heading slugs avoid collisions with explicitly numbered headings", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-slugs-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "README.md"),
    "# A\n# A-1\n# A\n[Third](#a-2) [Second](#a-1)\n",
  );
  const result = await auditMarkdownDocuments({ root, files: ["README.md"] });
  assert.equal(result.summary.headingCount, 3);
  assert.deepEqual(result.findings, []);
});

test("empty documentation set has zero coverage counts", async () => {
  const result = await auditMarkdownDocuments({
    root: process.cwd(),
    files: [],
  });
  assert.deepEqual(result.summary, {
    documentCount: 0,
    headingCount: 0,
    localLinkCount: 0,
    linkedDocumentCount: 0,
    unlinkedDocumentCount: 0,
  });
  assert.deepEqual(result.findings, []);
});

test("HTML anchors resolve in Markdown but code examples and comments cannot define targets", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anchors-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, "a.md"),
    [
      '<span id="MyAnchor">text</span>',
      "",
      '<a name="legacy"></a>',
      "",
      '<!-- <b id="fake"> -->',
      "",
      '`<a name="sample">`',
      "",
      "[valid](#MyAnchor) [legacy](#legacy)",
      "[fake](#fake)",
      "[sample](#sample)",
    ].join("\n"),
  );
  const result = await auditMarkdownDocuments({ root, files: ["a.md"] });
  assert.deepEqual(
    result.findings.map((f) => f.line),
    [10, 11],
  );
  await assert.rejects(
    auditMarkdownDocuments({ root, files: ["../bad.md"] }),
    /inside/,
  );
});

test("remote checking requires the exact selected link and deduplicates requests", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "links-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const checkLink = "https://docs.example.org/path";
  await fs.writeFile(
    path.join(root, "a.md"),
    `[a](${checkLink}) [b](${checkLink}) [c](https://example.org/other)`,
  );
  const calls = [];
  const options = {
    root,
    files: ["a.md"],
    checkUrl: async (url) => {
      calls.push(url);
      return "missing";
    },
  };
  assert.equal((await auditMarkdownDocuments(options)).findings.length, 0);
  await assert.rejects(
    auditMarkdownDocuments({
      ...options,
      checkLink: "https://example.org/absent",
    }),
    /absent/,
  );
  assert.deepEqual(calls, []);
  const result = await auditMarkdownDocuments({ ...options, checkLink });
  assert.deepEqual(calls, [checkLink]);
  assert.equal(result.findings.length, 2);
  assert.equal(result.summary.remoteLinkStatus, "missing");
});

test("HTTPS link checks pin public addresses and do not follow redirects or leak response bodies", async () => {
  const { checkDocumentationUrl, selectedUrl } =
    await import("../src/documentation-url.js");
  const url = "https://example.org/page";
  for (const bad of [
    "http://example.org/",
    "https://127.0.0.1/",
    "https://host.local/",
    "https://user@example.org/",
    "https://example.org/?q=token",
    "https://example.org:88/",
  ])
    assert.throws(() => selectedUrl(bad));
  for (const [ip, status, expected] of [
    ["127.0.0.1", 200, "unverified"],
    ["169.254.169.254", 200, "unverified"],
    ["10.0.0.1", 200, "unverified"],
    ["93.184.216.34", 302, "unverified"],
    ["93.184.216.34", 404, "missing"],
    ["93.184.216.34", 200, null],
  ]) {
    let calls = 0;
    const result = await checkDocumentationUrl(url, {
      resolve: (_, opts, cb) => cb(null, [{ address: ip }]),
      request: (target, opts, cb) => {
        assert.equal(opts.method, "HEAD");
        assert.equal(opts.agent, false);
        assert.ok(opts.signal);
        let fail;
        return {
          once(event, fn) {
            fail = fn;
          },
          end() {
            calls++;
            opts.lookup(target.hostname, {}, (error, address) => {
              if (error) return fail(error);
              assert.equal(address, ip);
              assert.equal(ip, "93.184.216.34");
              cb({ statusCode: status, destroy() {} });
            });
          },
        };
      },
    });
    assert.equal(result, expected);
    assert.equal(calls, 1);
  }
});
