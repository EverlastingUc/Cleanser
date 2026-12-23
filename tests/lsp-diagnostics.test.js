import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startLanguageServer } from "../src/lsp.js";

const template = fileURLToPath(
  new URL("../templates/cleanser.clns", import.meta.url),
);

async function startServer(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-lsp-"));
  await fs.copyFile(template, path.join(root, ".cleanser.clns"));
  await fs.writeFile(path.join(root, "a.js"), "const ok = 1;\n");

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const messages = [];
  stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    messages.push(JSON.parse(text.slice(text.indexOf("\r\n\r\n") + 4)));
  });
  const server = startLanguageServer({
    stdin,
    stdout,
    stderr: new PassThrough(),
  });
  t.after(async () => {
    server.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  const send = (message) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    stdin.write(
      "Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body,
    );
  };
  const waitFor = async (matches) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const found = messages.find(matches);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Timed out waiting for an LSP message.");
  };
  send({
    id: 1,
    method: "initialize",
    params: { rootUri: pathToFileURL(root).href },
  });
  await waitFor((message) => message.id === 1);
  return { root, send, waitFor, messages };
}

const published = (message) =>
  message.method === "textDocument/publishDiagnostics";

test("publishes diagnostics for the latest unsaved version only", async (t) => {
  const { root, send, waitFor, messages } = await startServer(t);
  const uri = pathToFileURL(path.join(root, "a.js")).href;
  send({
    method: "textDocument/didOpen",
    params: { textDocument: { uri, version: 1, text: "const ok = 1;\n" } },
  });
  send({
    method: "textDocument/didChange",
    params: {
      textDocument: { uri, version: 2 },
      contentChanges: [
        {
          range: {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 0 },
          },
          text: "export const pair = { ok: ok };\n",
        },
      ],
    },
  });

  const result = await waitFor(published);
  assert.equal(result.params.version, 2);
  assert.ok(result.params.diagnostics.some((d) => d.range.start.line === 1));
  assert.equal(messages.filter(published).length, 1);
  assert.equal(
    await fs.readFile(path.join(root, "a.js"), "utf8"),
    "const ok = 1;\n",
  );

  send({
    id: 2,
    method: "textDocument/codeAction",
    params: {
      textDocument: { uri },
      range: {
        start: { line: 0, character: 0 },
        end: { line: 2, character: 0 },
      },
    },
  });
  const actions = await waitFor((message) => message.id === 2);
  assert.ok(actions.result.length > 0);
  assert.ok(
    actions.result.some(
      (action) => action.command?.command === "cleanser.explainRule",
    ),
  );
  const edits = actions.result.filter((action) => action.edit);
  assert.ok(edits.length > 0);
  for (const action of edits) {
    assert.equal(action.edit.documentChanges[0].textDocument.version, 2);
  }
});

test("ignores documents outside the workspace", async (t) => {
  const { root, send, waitFor, messages } = await startServer(t);
  const uri = pathToFileURL(path.join(root, "..", "outside.js")).href;
  send({
    method: "textDocument/didOpen",
    params: { textDocument: { uri, version: 1, text: "debugger;\n" } },
  });
  send({
    id: 3,
    method: "textDocument/formatting",
    params: { textDocument: { uri } },
  });
  const response = await waitFor((message) => message.id === 3);
  assert.deepEqual(response.result, []);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(messages.filter(published).length, 0);
});

test("publishes TOML and XML diagnostics for unsaved documents", async (t) => {
  const { root, send, waitFor } = await startServer(t);
  for (const [name, source, code] of [
    ["settings.toml", "a=1\na=2\n", "toml-duplicate-key"],
    ["document.xml", "<root><child></root>", "syntax-error"],
  ]) {
    const file = path.join(root, name);
    await fs.writeFile(file, "");
    const uri = pathToFileURL(file).href;
    send({
      method: "textDocument/didOpen",
      params: {
        textDocument: { uri, version: 1, text: source },
      },
    });
    const message = await waitFor((m) => published(m) && m.params.uri === uri);
    assert.ok(
      message.params.diagnostics.some((d) => d.code === code),
      name,
    );
    assert.equal(await fs.readFile(file, "utf8"), "");
  }
});

test("publishes component diagnostics for unsaved Svelte and Astro", async (t) => {
  const { root, send, waitFor } = await startServer(t);
  for (const [name, source] of [
    ["App.svelte", "{@html content}"],
    ["Page.astro", "<div set:html={content} />"],
  ]) {
    const file = path.join(root, name);
    await fs.writeFile(file, "");
    const uri = pathToFileURL(file).href;
    send({
      method: "textDocument/didOpen",
      params: { textDocument: { uri, version: 1, text: source } },
    });
    const message = await waitFor((m) => published(m) && m.params.uri === uri);
    assert.ok(
      message.params.diagnostics.some((d) => d.code === "component-raw-html"),
    );
    assert.equal(await fs.readFile(file, "utf8"), "");
  }
});

test("publishes language group diagnostics for unsaved documents", async (t) => {
  const { root, send, waitFor } = await startServer(t);
  for (const [name, source, code] of [
    ["a.cs", "class A { bool x = 1; }", "incompatible-literal"],
    ["a.swift", "let x: Bool = 1", "incompatible-literal"],
    ["a.dart", "bool f() { return 1; }", "incompatible-literal"],
    ["a.py", "eval(x)\n", "dynamic-code-review"],
    ["a.sql", "DELETE FROM users;", "sql-unbounded-write"],
    ["a.sh", 'eval "$x"\n', "dynamic-code-review"],
    ["a.ps1", "Invoke-Expression $x", "dynamic-code-review"],
  ]) {
    const file = path.join(root, name);
    await fs.writeFile(file, "");
    const uri = pathToFileURL(file).href;
    send({
      method: "textDocument/didOpen",
      params: { textDocument: { uri, version: 1, text: source } },
    });
    const message = await waitFor((m) => published(m) && m.params.uri === uri);
    assert.ok(
      message.params.diagnostics.some((d) => d.code === code),
      name,
    );
    assert.equal(await fs.readFile(file, "utf8"), "");
  }
});
