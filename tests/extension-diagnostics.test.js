import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const extensionPath = fileURLToPath(new URL("..", import.meta.url));

// Just enough of the VS Code API to activate the extension and edit a file.
function fakeVscode(root, document, published) {
  const listeners = {};
  const disposable = { dispose() {} };
  const anything = () =>
    new Proxy(function () {}, {
      get: (target, key) => (key === "then" ? undefined : anything()),
      apply: () => disposable,
      construct: () => ({}),
    });
  const namespace = (known) =>
    new Proxy(known, {
      get: (target, key) => (key in target ? target[key] : anything()),
    });

  const workspace = namespace({
    textDocuments: [document],
    createFileSystemWatcher: () => ({
      onDidChange: () => disposable,
      onDidCreate: () => disposable,
      onDidDelete: () => disposable,
      dispose() {},
    }),
    getWorkspaceFolder: () => ({ uri: { fsPath: root } }),
    onDidSaveTextDocument(listener) {
      listeners.save = listener;
      return disposable;
    },
    async applyEdit() {
      listeners.applied = true;
      return true;
    },
    onDidChangeTextDocument(listener) {
      listeners.change = listener;
      return disposable;
    },
  });
  const languages = namespace({
    createDiagnosticCollection: () => ({
      set: (uri, items) => published.push(items),
      delete() {},
      dispose() {},
    }),
  });
  const window = namespace({
    activeTextEditor: undefined,
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
  });
  const api = namespace({
    workspace,
    languages,
    window,
    Range: class {
      constructor(start, end) {
        Object.assign(this, { start, end });
      }
    },
    Diagnostic: class {
      constructor(range, message, severity) {
        Object.assign(this, { range, message, severity });
      }
    },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
  });
  return { api, listeners };
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for diagnostics.");
}

test("extension reports diagnostics for unsaved edits", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-ext-"));
  const filePath = path.join(root, "a.js");
  await fs.copyFile(
    path.join(extensionPath, "templates", "cleanser.clns"),
    path.join(root, ".cleanser.clns"),
  );
  await fs.writeFile(filePath, "const ok = 1;\n");

  let text = "const ok = 1;\n";
  const document = {
    uri: { scheme: "file", fsPath: filePath, toString: () => filePath },
    fileName: filePath,
    languageId: "javascript",
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset) => offset,
  };
  const published = [];
  const { api, listeners } = fakeVscode(root, document, published);
  const load = Module._load;
  Module._load = (request, ...rest) =>
    request === "vscode" ? api : load.call(Module, request, ...rest);
  const subscriptions = [];
  t.after(async () => {
    Module._load = load;
    for (const item of subscriptions) item?.dispose?.();
    await fs.rm(root, { recursive: true, force: true });
  });

  const require = createRequire(import.meta.url);
  const { activate } = require("../vscode/extension.cjs");
  await activate({ extensionPath, subscriptions });
  await waitFor(() => published.length === 1);
  assert.deepEqual(published[0], []);

  text = "const ok = 1;\nif (ok == 1) {}\n";
  document.version = 2;
  listeners.change({ document, contentChanges: [{}] });
  await waitFor(() => published.length === 2);
  assert.equal(published[1][0].code, "empty-block");
  assert.equal(await fs.readFile(filePath, "utf8"), "const ok = 1;\n");

  // Opt-in approval mode leaves automatic file writes to the terminal watcher.
  for (const decision of ["APPROVE", "DECLINE"]) {
    await fs.writeFile(
      path.join(root, ".cleanser.clns"),
      `cleanser:\n  trigger: onSave\n  approvals:\n    a.js: ${decision}\n`,
    );
    text = "const ok=1";
    document.version++;
    await fs.writeFile(filePath, text);
    listeners.save(document);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(listeners.applied, undefined);
    assert.equal(await fs.readFile(filePath, "utf8"), text);
  }
});
