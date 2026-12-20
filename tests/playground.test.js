import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startPlaygroundServer } from "../src/playground.js";

const configTemplatePath = fileURLToPath(
  new URL("../templates/cleanser.clns", import.meta.url),
);

test("playground formats local input without writing project files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-playground-"));
  const originalPath = path.join(root, "sample.js");
  const original = "const untouched=1";
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    await fs.readFile(configTemplatePath, "utf8"),
  );
  await fs.writeFile(originalPath, original);
  const playground = await startPlaygroundServer({ root });

  try {
    assert.match(playground.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await fetch(playground.url);
    assert.equal(page.status, 200);
    assert.match(
      page.headers.get("content-security-policy"),
      /script-src 'nonce-/,
    );
    assert.match(await page.text(), /Cleanser Playground/);

    const formatted = await fetch(new URL("/format", playground.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        language: "javascript",
        source: "const answer=42",
      }),
    });
    assert.equal(formatted.status, 200);
    assert.equal((await formatted.json()).formatted, "const answer = 42;\n");
    assert.equal(await fs.readFile(originalPath, "utf8"), original);

    const caseInsensitiveContentType = await fetch(
      new URL("/format", playground.url),
      {
        method: "POST",
        headers: { "Content-Type": "Application/JSON ; charset=UTF-8" },
        body: JSON.stringify({
          language: "javascript",
          source: "const compatible=42",
        }),
      },
    );
    assert.equal(caseInsensitiveContentType.status, 200);
    assert.equal(
      (await caseInsensitiveContentType.json()).formatted,
      "const compatible = 42;\n",
    );

    const invalid = await fetch(new URL("/format", playground.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: "python", source: "print(1)" }),
    });
    assert.equal(invalid.status, 400);

    const oversized = await fetch(new URL("/format", playground.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        language: "javascript",
        source: "x".repeat(1_000_000),
      }),
    });
    assert.equal(oversized.status, 413);
  } finally {
    await playground.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("playground refuses to listen on non-loopback addresses", async () => {
  await assert.rejects(
    startPlaygroundServer({ root: process.cwd(), host: "0.0.0.0" }),
    /loopback addresses/,
  );
});

test("playground returns guarded diffs, syntax diagnostics and isolated presets without executing input", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-play-"));
  await fs.copyFile(configTemplatePath, path.join(root, ".cleanser.clns"));
  const app = await startPlaygroundServer({ root });
  t.after(async () => {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const send = async (
    source,
    language = "javascript",
    preset = "project",
    origin,
  ) =>
    fetch(new URL("/format", app.url), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(origin ? { origin } : {}),
      },
      body: JSON.stringify({ source, language, preset }),
    });
  const sample = 'function run(){return "hello"}';
  const four = await (await send(sample, "javascript", "four")).json();
  assert.match(four.formatted, /    return 'hello'/);
  assert.match(four.diff, /^---/);
  const project = await (await send(sample)).json();
  assert.match(project.formatted, /  return "hello"/);
  assert.equal((await (await send(project.formatted)).json()).diff, "");
  const broken = await send("const = ;");
  assert.equal(broken.status, 422);
  assert.equal((await broken.json()).diagnostics[0].line, 1);
  assert.equal((await send("<tag></wrong>", "xml")).status, 422);
  assert.equal((await send("x = 42\n", "toml")).status, 200);
  assert.equal((await send(sample, "javascript", "bad")).status, 400);
  assert.equal(
    (await send(sample, "javascript", "two", "https://example.invalid")).status,
    403,
  );
  assert.equal(
    (await send("throw new Error('must never execute')")).status,
    200,
  );
  assert.deepEqual(await fs.readdir(root), [".cleanser.clns"]);
});

test("playground reset and source changes discard stale responses and clear the accessible preview", async (t) => {
  const { runInNewContext } = await import("node:vm");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-play-reset-"));
  await fs.copyFile(configTemplatePath, path.join(root, ".cleanser.clns"));
  const app = await startPlaygroundServer({ root });
  t.after(async () => {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const page = await (await fetch(app.url)).text();
  assert.match(page, /aria-live="polite"/);
  const handlers = {},
    elements = {};
  for (const name of [
    "source",
    "language",
    "preset",
    "result",
    "diff",
    "diagnostics",
    "status",
    "format",
    "reset",
  ]) {
    elements["#" + name] = {
      value: "sample",
      defaultValue: "initial",
      addEventListener: (key, callback) => {
        handlers[name + key] = callback;
      },
      focus() {
        this.focused = true;
      },
    };
  }
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  // Only execute the bundled client script in this fixture. User input stays data.
  runInNewContext(page.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)[1], {
    document: { querySelector: (id) => elements[id] },
    fetch: () => pending,
  });
  const formatting = handlers.formatclick();
  handlers.resetclick();
  resolve({
    ok: true,
    json: async () => ({ formatted: "obsolete", diff: "obsolete" }),
  });
  await formatting;
  assert.equal(elements["#result"].value, "");
  assert.equal(elements["#source"].value, "initial");
  assert.equal(elements["#source"].focused, true);
  assert.equal(elements["#preset"].value, "project");
  await handlers.formatclick();
  assert.equal(elements["#result"].value, "obsolete");
  handlers.sourceinput();
  assert.equal(elements["#result"].value, "");
});
