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
  const statusItem = { show() {}, hide() {}, dispose() {} };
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
      onDidChange: (listener) => {
        listeners.configChange = listener;
        return disposable;
      },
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
    registerCodeActionsProvider(selector, provider) {
      listeners.actions = provider.provideCodeActions;
      return disposable;
    },
    registerDocumentRangeFormattingEditProvider(selector, provider) {
      listeners.range = provider.provideDocumentRangeFormattingEdits;
      return disposable;
    },
    createDiagnosticCollection: () => ({
      set: (uri, items) => published.push(items),
      delete() {},
      dispose() {},
    }),
  });
  const window = namespace({
    activeTextEditor: { document },
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    createStatusBarItem: () => statusItem,
  });
  const api = namespace({
    workspace,
    languages,
    window,
    TextEdit: { replace: (range, newText) => ({ range, newText }) },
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
    CodeAction: class {
      constructor(title, kind) {
        Object.assign(this, { title, kind });
      }
    },
    CodeActionKind: { QuickFix: "quickfix", Empty: "" },
  });
  return { api, listeners, statusItem };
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
    offsetAt: (position) => position,
  };
  const published = [];
  const { api, listeners, statusItem } = fakeVscode(root, document, published);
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

  text = "const item = 1;\nexport const pair = { item: item };\n";
  document.version++;
  listeners.change({ document, contentChanges: [{}] });
  await waitFor(() => published.length === 3);
  const diagnostic = published[2].find(
    (item) => item.code === "object-shorthand",
  );
  assert.ok(diagnostic);
  const actions = (item) =>
    listeners.actions(document, {}, { diagnostics: [item] });
  assert.ok(
    actions(diagnostic).some(
      (action) => action.command.command === "cleanser.applyQuickFix",
    ),
  );
  assert.deepEqual(actions({ ...diagnostic, source: "Other extension" }), []);
  document.version++;
  assert.ok(
    actions(diagnostic).every(
      (action) => action.command.command !== "cleanser.applyQuickFix",
    ),
  );
  // Refresh diagnostics without granting permission to edit this rule.
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  rule_approvals:\n    object-shorthand: DECLINE\n",
  );
  listeners.configChange();
  await waitFor(() => published.length === 4);
  const declined = published[3].find(
    (item) => item.code === "object-shorthand",
  );
  assert.ok(declined);
  assert.ok(
    actions(declined).every(
      (action) => action.command.command !== "cleanser.applyQuickFix",
    ),
  );

  // Opt-in approval mode leaves automatic file writes to the terminal watcher.
  for (const decision of ["APPROVE", "DECLINE", "UNDECIDED"]) {
    await fs.writeFile(
      path.join(root, ".cleanser.clns"),
      `cleanser:\n  trigger: onSave\n  approvals:\n    ${decision === "UNDECIDED" ? "other.js: APPROVE" : "a.js: " + decision}\n`,
    );
    text = "const ok=1";
    document.version++;
    await fs.writeFile(filePath, text);
    listeners.configChange();
    await waitFor(() => statusItem.text === "Cleanser: " + decision);
    const edits = await listeners.range(document, {
      start: 0,
      end: text.length,
    });
    assert.equal(edits.length, decision === "APPROVE" ? 1 : 0);
    listeners.save(document);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(listeners.applied, undefined);
    assert.equal(await fs.readFile(filePath, "utf8"), text);
  }
});
