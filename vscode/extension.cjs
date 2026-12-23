"use strict";

const vscode = require("vscode");
const { createHash, randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const activeDocuments = new Set();
let output;

async function loadCleanserModules(context) {
  const root = path.resolve(context.extensionPath);
  const configUrl = pathToFileURL(path.join(root, "src", "config.js")).href;
  const cleanerUrl = pathToFileURL(path.join(root, "src", "cleaner.js")).href;
  const analyzerUrl = pathToFileURL(path.join(root, "src", "analyzer.js")).href;
  const explanationUrl = pathToFileURL(
    path.join(root, "src", "rule-explanation.js"),
  ).href;
  const approvalUrl = pathToFileURL(
    path.join(root, "src", "approval-policy.js"),
  ).href;
  const [
    configModule,
    cleanerModule,
    analyzerModule,
    approvalModule,
    explanationModule,
  ] = await Promise.all([
    import(configUrl),
    import(cleanerUrl),
    import(analyzerUrl),
    import(approvalUrl),
    import(explanationUrl),
  ]);
  return {
    loadConfig: configModule.loadConfig,
    approvalStatus: approvalModule.approvalStatus,
    allowsAutomaticFormatting: approvalModule.allowsAutomaticFormatting,
    cleanProject: cleanerModule.cleanProject,
    formatSource: cleanerModule.formatSource,
    compareAstEquivalence: cleanerModule.compareAstEquivalence,
    createBackup: cleanerModule.createBackup,
    isIncludedPath: cleanerModule.isIncludedPath,
    isSafeProjectFile: cleanerModule.isSafeProjectFile,
    resolveFileConfig: cleanerModule.resolveFileConfig,
    analyzeProject: analyzerModule.analyzeProject,
    listRules: analyzerModule.listRules,
    explainRule: explanationModule.explainRule,
    createSafeFixPlan: analyzerModule.createSafeFixPlan,
    applySafeFixPlan: analyzerModule.applySafeFixPlan,
  };
}

function changedSpan(original, formatted) {
  let start = 0;
  const limit = Math.min(original.length, formatted.length);
  while (start < limit && original[start] === formatted[start]) start++;
  if (
    start > 0 &&
    /[\uD800-\uDBFF]/u.test(original[start - 1]) &&
    /[\uDC00-\uDFFF]/u.test(original[start] ?? "")
  ) {
    start--;
  }
  let suffix = 0;
  while (
    suffix < original.length - start &&
    suffix < formatted.length - start &&
    original[original.length - suffix - 1] ===
      formatted[formatted.length - suffix - 1]
  ) {
    suffix++;
  }
  return {
    start,
    end: original.length - suffix,
    newText: formatted.slice(start, formatted.length - suffix),
  };
}

async function formatRange(document, range, modules) {
  if (document.uri.scheme !== "file" || !isSupported(document) || !range) {
    return [];
  }
  const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!workspace) return [];
  const relative = path.relative(workspace.uri.fsPath, document.fileName);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative) ||
    !(await modules.isSafeProjectFile(workspace.uri.fsPath, document.fileName))
  ) {
    return [];
  }
  const normalized = relative.split(path.sep).join("/");
  const config = await modules.loadConfig(workspace.uri.fsPath);
  if (
    !config.enabled ||
    !modules.isIncludedPath(normalized, config) ||
    !modules.allowsAutomaticFormatting(config, normalized)
  )
    return [];
  const fileConfig = modules.resolveFileConfig(config, normalized);
  const original = document.getText();
  const version = document.version;
  const formatted = await modules.formatSource(
    original,
    document.fileName,
    fileConfig,
    {
      start: document.offsetAt(range.start),
      end: document.offsetAt(range.end),
    },
  );
  if (formatted === original) return [];
  const verification = await modules.compareAstEquivalence(
    original,
    formatted,
    document.fileName,
    fileConfig,
  );
  if (!verification.equivalent) {
    output.appendLine(
      `Skipped range formatting for ${normalized}: source-equivalence check failed (${verification.difference}).`,
    );
    return [];
  }
  const latest = await modules.loadConfig(workspace.uri.fsPath);
  if (
    !modules.allowsAutomaticFormatting(latest, normalized) ||
    !modules.isIncludedPath(normalized, latest) ||
    JSON.stringify(latest) !== JSON.stringify(config) ||
    JSON.stringify(latest._editorConfigs) !==
      JSON.stringify(config._editorConfigs) ||
    !(await modules.isSafeProjectFile(
      workspace.uri.fsPath,
      document.fileName,
    )) ||
    document.isClosed ||
    document.version !== version ||
    document.getText() !== original
  )
    return [];
  const change = changedSpan(original, formatted);
  if (change.start === change.end && change.newText === "") return [];
  return [
    vscode.TextEdit.replace(
      new vscode.Range(
        document.positionAt(change.start),
        document.positionAt(change.end),
      ),
      change.newText,
    ),
  ];
}

function isSupported(document) {
  return [
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
    ".html",
    ".css",
    ".scss",
    ".json",
    ".jsonc",
    ".yaml",
    ".yml",
    ".md",
    ".vue",
    ".toml",
    ".xml",
    ".svg",
    ".sql",
    ".svelte",
    ".astro",
    ".sh",
    ".bash",
    ".zsh",
    ".ksh",
    ".bats",
    ".ps1",
    ".psm1",
    ".psd1",
    ".java",
    ".php",
    ".py",
    ".c",
    ".cpp",
    ".cc",
    ".cxx",
    ".hpp",
    ".rs",
    ".cs",
    ".go",
    ".rb",
    ".swift",
    ".kt",
    ".dart",
    ".lua",
  ].includes(path.extname(document.fileName).toLowerCase());
}

async function formatDocument(document, modules, manual = false) {
  if (document.uri.scheme !== "file" || !isSupported(document)) return;
  const key = document.uri.toString();
  if (activeDocuments.has(key)) return;

  const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!workspace) return;

  activeDocuments.add(key);
  try {
    const config = await modules.loadConfig(workspace.uri.fsPath);
    if (!config.enabled) {
      if (manual) {
        void vscode.window.showInformationMessage(
          "Cleanser is disabled in .cleanser.clns.",
        );
      }
      return;
    }
    if (
      !manual &&
      (config.trigger !== "onSave" || config.approvals !== undefined)
    )
      return;
    // With explicit approvals the terminal watcher owns automatic disk writes.

    const relative = path.relative(workspace.uri.fsPath, document.fileName);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      return;
    }
    if (
      !(await modules.isSafeProjectFile(
        workspace.uri.fsPath,
        document.fileName,
      ))
    ) {
      output.appendLine("Skipped linked or non-file path: " + relative);
      return;
    }
    if (!modules.isIncludedPath(relative, config)) return;
    const fileConfig = modules.resolveFileConfig(config, relative);

    const original = document.getText();
    const originalVersion = document.version;
    let formatted;
    try {
      formatted = await modules.formatSource(
        original,
        document.fileName,
        fileConfig,
      );
    } catch (error) {
      const message = error.message.split("\n")[0];
      if (config.safety.skip_on_syntax_error) {
        output.appendLine("Skipped " + relative + ": " + message);
      } else {
        output.appendLine("Error " + relative + ": " + message);
        void vscode.window.showErrorMessage(
          "Cleanser could not format " + relative + ": " + message,
        );
      }
      return;
    }
    if (formatted === original) return;

    const comparison = await modules.compareAstEquivalence(
      original,
      formatted,
      document.fileName,
      fileConfig,
    );
    if (!comparison.equivalent) {
      const message =
        "source equivalence check failed: " + comparison.difference;
      output.appendLine("Skipped " + relative + ": " + message);
      if (manual) {
        void vscode.window.showWarningMessage(
          "Cleanser did not format " + relative + " because " + message,
        );
      }
      return;
    }

    if (
      document.version !== originalVersion ||
      document.getText() !== original ||
      document.isClosed
    )
      return;
    if (config.safety.create_backup) {
      await modules.createBackup(
        workspace.uri.fsPath,
        document.fileName,
        original,
      );
    }

    if (!manual) {
      const latest = await modules.loadConfig(workspace.uri.fsPath);
      if (latest.approvals !== undefined || latest.trigger !== "onSave") return;
    }
    if (
      document.version !== originalVersion ||
      document.getText() !== original ||
      document.isClosed
    )
      return;
    const edit = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(
      document.positionAt(0),
      document.positionAt(original.length),
    );
    edit.replace(document.uri, fullRange, formatted);
    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied)
      throw new Error("VS Code could not apply the formatting edit.");
    const saved = await document.save();
    if (!saved)
      throw new Error("VS Code could not save the formatted document.");
    output.appendLine("Formatted " + relative);
  } catch (error) {
    output.appendLine("Cleanser error: " + error.message);
  } finally {
    activeDocuments.delete(key);
  }
}

async function analyzeDocument(
  document,
  modules,
  diagnostics,
  output,
  analysisSnapshots,
  isCurrent,
) {
  if (document.uri.scheme !== "file") return;
  const documentKey = document.uri.toString();
  const sourceSnapshot = document.getText();
  const documentVersion = document.version;
  const sourceHash = createHash("sha256")
    .update(sourceSnapshot, "utf8")
    .digest("hex");
  const clearAnalysis = () => {
    if (!isCurrent()) return;
    analysisSnapshots.delete(documentKey);
    diagnostics.delete(document.uri);
  };
  if (
    ![
      ".js",
      ".jsx",
      ".ts",
      ".tsx",
      ".mjs",
      ".cjs",
      ".mts",
      ".cts",
      ".toml",
      ".xml",
      ".svg",
      ".svelte",
      ".astro",
      ".sql",
      ".sh",
      ".bash",
      ".zsh",
      ".ksh",
      ".bats",
      ".ps1",
      ".psm1",
      ".psd1",
      ".py",
      ".java",
      ".cs",
      ".php",
      ".rb",
      ".kt",
      ".lua",
      ".c",
      ".cpp",
      ".cc",
      ".cxx",
      ".hpp",
      ".rs",
      ".go",
      ".swift",
      ".dart",
    ].includes(path.extname(document.fileName).toLowerCase())
  ) {
    clearAnalysis();
    return;
  }

  const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!workspace) {
    clearAnalysis();
    return;
  }

  try {
    const config = await modules.loadConfig(workspace.uri.fsPath);
    if (!config.enabled) {
      clearAnalysis();
      return;
    }
    const relative = path.relative(workspace.uri.fsPath, document.fileName);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative) ||
      !modules.isIncludedPath(relative, config) ||
      !(await modules.isSafeProjectFile(
        workspace.uri.fsPath,
        document.fileName,
      ))
    ) {
      clearAnalysis();
      return;
    }

    const findings = await modules.analyzeProject({
      root: workspace.uri.fsPath,
      config,
      sourceOverrides: new Map([
        [path.normalize(document.fileName), sourceSnapshot],
      ]),
    });
    // A newer run owns the diagnostics once the document has moved on.
    if (
      !isCurrent() ||
      document.isClosed ||
      document.version !== documentVersion
    )
      return;
    const sourceLength = sourceSnapshot.length;
    const fileDiagnostics = findings
      .filter(
        (finding) => finding.filePath === relative.split(path.sep).join("/"),
      )
      .map((finding) => {
        const start = Math.max(0, Math.min(sourceLength, finding.start ?? 0));
        const end = Math.max(
          start,
          Math.min(sourceLength, finding.end ?? start),
        );
        const diagnostic = new vscode.Diagnostic(
          new vscode.Range(
            document.positionAt(start),
            document.positionAt(end),
          ),
          finding.message,
          finding.severity === "error"
            ? vscode.DiagnosticSeverity.Error
            : finding.severity === "warning"
              ? vscode.DiagnosticSeverity.Warning
              : vscode.DiagnosticSeverity.Information,
        );
        diagnostic.code = finding.ruleId;
        diagnostic.source = "Cleanser";
        return diagnostic;
      });
    analysisSnapshots.set(documentKey, {
      version: documentVersion,
      sourceHash,
      config: modules.resolveFileConfig(
        config,
        relative.split(path.sep).join("/"),
      ),
      diagnosticKeys: new Set(
        fileDiagnostics.map((diagnostic) =>
          JSON.stringify([
            diagnostic.code,
            document.offsetAt(diagnostic.range.start),
            document.offsetAt(diagnostic.range.end),
          ]),
        ),
      ),
    });
    diagnostics.set(document.uri, fileDiagnostics);
  } catch (error) {
    if (
      !isCurrent() ||
      document.isClosed ||
      document.version !== documentVersion
    )
      return;
    clearAnalysis();
    output.appendLine("Analysis error: " + error.message);
  }
}

async function activate(context) {
  output = vscode.window.createOutputChannel("Cleanser");
  context.subscriptions.push(output);

  const modules = await loadCleanserModules(context);
  const previewContent = new Map();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("cleanser-preview", {
      provideTextDocumentContent(uri) {
        return previewContent.get(uri.toString()) ?? "";
      },
    }),
  );
  const statusItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    20,
  );
  statusItem.command = "cleanser.formatCurrentFile";
  let statusGeneration = 0;
  async function updateStatus(editor) {
    const generation = ++statusGeneration;
    const document = editor?.document;
    if (!document || document.uri.scheme !== "file" || !isSupported(document)) {
      statusItem.hide();
      return;
    }
    const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
    if (!workspace) {
      statusItem.hide();
      return;
    }
    try {
      const config = await modules.loadConfig(workspace.uri.fsPath);
      const relative = path.relative(workspace.uri.fsPath, document.fileName);
      const safe = await modules.isSafeProjectFile(
        workspace.uri.fsPath,
        document.fileName,
      );
      if (generation !== statusGeneration) return;
      if (
        !safe ||
        !config.enabled ||
        !modules.isIncludedPath(relative, config)
      ) {
        statusItem.text = "$(circle-slash) Cleanser";
        statusItem.tooltip = "Cleanser is disabled for this file or workspace.";
      } else if (config.approvals !== undefined) {
        const approval = modules.approvalStatus(config, relative);
        statusItem.text = "Cleanser: " + approval;
        statusItem.tooltip =
          approval === "APPROVE"
            ? "Automatic formatting via cleanser watch. Click to format manually."
            : "Automatic formatting skipped. Change approval in the terminal.";
      } else {
        statusItem.text = "$(sparkle) Cleanser";
        statusItem.tooltip =
          config.trigger === "onSave"
            ? "Cleanser formats this file on save. Click to format now."
            : "Click to format this file with Cleanser.";
      }
    } catch (error) {
      if (generation !== statusGeneration) return;
      statusItem.text = "$(warning) Cleanser";
      statusItem.tooltip = error.message;
    }
    statusItem.show();
  }
  statusItem.show();
  context.subscriptions.push(statusItem);
  const diagnostics = vscode.languages.createDiagnosticCollection("cleanser");
  const analysisTimers = new Map();
  const analysisGenerations = new Map();
  const analysisSnapshots = new Map();
  context.subscriptions.push(diagnostics, {
    dispose() {
      for (const timer of analysisTimers.values()) clearTimeout(timer);
      analysisTimers.clear();
      analysisGenerations.clear();
      analysisSnapshots.clear();
    },
  });
  const scheduleAnalysis = (document, delay = 100) => {
    if (document.uri.scheme !== "file" || !isSupported(document)) return;
    const key = document.uri.toString();
    clearTimeout(analysisTimers.get(key));
    const generation = Symbol();
    analysisGenerations.set(key, generation);
    const timer = setTimeout(() => {
      analysisTimers.delete(key);
      void analyzeDocument(
        document,
        modules,
        diagnostics,
        output,
        analysisSnapshots,
        () => analysisGenerations.get(key) === generation,
      );
    }, delay);
    analysisTimers.set(key, timer);
  };
  const saveListener = vscode.workspace.onDidSaveTextDocument((document) => {
    void formatDocument(document, modules, false);
    scheduleAnalysis(document);
    void updateStatus(vscode.window.activeTextEditor);
  });
  const changeListener = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.contentChanges.length === 0) return;
    scheduleAnalysis(event.document, 400);
  });
  const openListener = vscode.workspace.onDidOpenTextDocument((document) =>
    scheduleAnalysis(document),
  );
  for (const document of vscode.workspace.textDocuments) {
    scheduleAnalysis(document);
  }
  context.subscriptions.push(changeListener, openListener);
  const activeEditorListener = vscode.window.onDidChangeActiveTextEditor(
    (editor) => void updateStatus(editor),
  );
  const configurationListener = vscode.workspace.onDidChangeConfiguration(
    () => void updateStatus(vscode.window.activeTextEditor),
  );
  const approvalConfigWatcher = vscode.workspace.createFileSystemWatcher(
    "**/{.cleanser.clns,.cleanser.json}",
  );
  for (const event of ["onDidChange", "onDidCreate", "onDidDelete"]) {
    context.subscriptions.push(
      approvalConfigWatcher[event](() => {
        for (const document of vscode.workspace.textDocuments) {
          analysisSnapshots.delete(document.uri.toString());
          scheduleAnalysis(document);
        }
        void updateStatus(vscode.window.activeTextEditor);
      }),
    );
  }
  context.subscriptions.push(approvalConfigWatcher);
  const closeListener = vscode.workspace.onDidCloseTextDocument((document) => {
    if (document.uri.scheme === "cleanser-preview") {
      previewContent.delete(document.uri.toString());
      return;
    }
    clearTimeout(analysisTimers.get(document.uri.toString()));
    analysisTimers.delete(document.uri.toString());
    analysisGenerations.delete(document.uri.toString());
    diagnostics.delete(document.uri);
    analysisSnapshots.delete(document.uri.toString());
  });
  const explain = vscode.commands.registerCommand(
    "cleanser.explainRule",
    async (ruleId, documentUri) => {
      const rule = modules
        .listRules()
        .find((candidate) => candidate.id === ruleId);
      if (!rule) return;
      const document = documentUri
        ? vscode.workspace.textDocuments.find(
            (candidate) => candidate.uri.toString() === documentUri.toString(),
          )
        : undefined;
      const workspace = document
        ? vscode.workspace.getWorkspaceFolder(document.uri)
        : vscode.workspace.workspaceFolders?.[0];
      let explanation = rule;
      if (workspace) {
        try {
          const config = await modules.loadConfig(workspace.uri.fsPath);
          const relativePath = document
            ? path
                .relative(workspace.uri.fsPath, document.fileName)
                .split(path.sep)
                .join("/")
            : undefined;
          explanation = modules.explainRule(rule.id, config, relativePath);
        } catch (error) {
          output.appendLine("Could not load rule severity: " + error.message);
        }
      }
      void vscode.window.showInformationMessage(
        `${explanation.id} (${explanation.severity}): ${explanation.description}`,
      );
    },
  );
  async function fixConfig(document) {
    const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
    if (!root || !(await modules.isSafeProjectFile(root, document.fileName)))
      return;
    const config = await modules.loadConfig(root);
    if (
      config.enabled &&
      modules.isIncludedPath(path.relative(root, document.fileName), config)
    )
      return config;
  }
  async function stillAllowed(document, plan) {
    const config = await fixConfig(document);
    return (
      config &&
      plan.fixes.every(
        (fix) =>
          config.rule_approvals === undefined ||
          config.rule_approvals[fix.ruleId] === "APPROVE",
      )
    );
  }
  const applyQuickFixCommand = vscode.commands.registerCommand(
    "cleanser.applyQuickFix",
    async (
      documentUri,
      expectedVersion,
      expectedSourceHash,
      ruleId,
      start,
      end,
    ) => {
      const document = vscode.workspace.textDocuments.find(
        (candidate) => candidate.uri.toString() === documentUri?.toString(),
      );
      if (
        !document ||
        document.version !== expectedVersion ||
        createHash("sha256")
          .update(document.getText(), "utf8")
          .digest("hex") !== expectedSourceHash
      ) {
        void vscode.window.showInformationMessage(
          "Cleanser: this quick fix is stale because the document changed. Run analysis again.",
        );
        return;
      }

      if (document.isDirty) {
        void vscode.window.showInformationMessage(
          "Cleanser: save the document before applying an analyzer fix.",
        );
        return;
      }
      const source = document.getText();
      const diskSource = new TextDecoder("utf-8", { fatal: true }).decode(
        await vscode.workspace.fs.readFile(document.uri),
      );
      if (diskSource !== source) {
        void vscode.window.showInformationMessage(
          "Cleanser: the document differs from disk. Save or reload it, then run the fix again.",
        );
        return;
      }

      const config = await fixConfig(document);
      if (!config) return;
      const plan = modules.createSafeFixPlan(
        source,
        document.fileName,
        [{ ruleId, start, end }],
        config,
      );
      if (plan.fixes.length !== 1 || plan.conflicts.length > 0) {
        const reason =
          plan.assessments[0]?.reason ??
          "No verified automatic transformation is available for this finding.";
        void vscode.window.showInformationMessage(
          "Cleanser: no automatic fix was applied. " + reason,
        );
        return;
      }

      const updatedSource = modules.applySafeFixPlan(source, plan);
      const previewId = randomUUID();
      const beforeUri = document.uri.with({
        scheme: "cleanser-preview",
        query: `${previewId}:before`,
      });
      const afterUri = document.uri.with({
        scheme: "cleanser-preview",
        query: `${previewId}:after`,
      });
      previewContent.set(beforeUri.toString(), source);
      previewContent.set(afterUri.toString(), updatedSource);
      await vscode.commands.executeCommand(
        "vscode.diff",
        beforeUri,
        afterUri,
        `Cleanser Quick Fix Preview: ${path.basename(document.fileName)}`,
        { preview: true },
      );

      const applyLabel = "Apply this safe fix";
      const choice = await vscode.window.showInformationMessage(
        `Preview ready: ${plan.fixes[0].title}. Review the diff before applying.`,
        { modal: true },
        applyLabel,
      );
      if (choice !== applyLabel) {
        output.appendLine(
          `Previewed quick fix "${plan.fixes[0].title}" for ${document.fileName}; no edit was applied.`,
        );
        return;
      }

      const latestDiskSource = new TextDecoder("utf-8", { fatal: true }).decode(
        await vscode.workspace.fs.readFile(document.uri),
      );
      if (
        !(await stillAllowed(document, plan)) ||
        document.version !== expectedVersion ||
        document.isDirty ||
        document.getText() !== source ||
        latestDiskSource !== source ||
        createHash("sha256").update(source, "utf8").digest("hex") !==
          expectedSourceHash
      ) {
        void vscode.window.showInformationMessage(
          "Cleanser: the source changed while the preview was open. No edit was applied; run analysis again.",
        );
        return;
      }

      const change = changedSpan(source, updatedSource);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(change.start),
          document.positionAt(change.end),
        ),
        change.newText,
      );
      const applied = await vscode.workspace.applyEdit(edit);
      if (!applied) {
        throw new Error("VS Code could not apply the reviewed safe fix.");
      }
      output.appendLine(
        `Applied reviewed quick fix "${plan.fixes[0].title}" to ${document.fileName}.`,
      );
      void vscode.window.showInformationMessage(
        "Cleanser applied the reviewed fix. Inspect the unsaved editor change before saving.",
      );
    },
  );

  const explanationProvider = vscode.languages.registerCodeActionsProvider(
    [
      "javascript",
      "javascriptreact",
      "typescript",
      "typescriptreact",
      "toml",
      "xml",
      "svg",
    ],
    {
      provideCodeActions(document, _range, actionContext) {
        return actionContext.diagnostics
          .filter(
            (diagnostic) =>
              diagnostic.source === "Cleanser" &&
              typeof diagnostic.code === "string",
          )
          .flatMap((diagnostic) => {
            const actions = [];
            const start = document.offsetAt(diagnostic.range.start);
            const end = document.offsetAt(diagnostic.range.end);
            const source = document.getText();
            const snapshot = analysisSnapshots.get(document.uri.toString());
            const snapshotIsCurrent =
              snapshot?.version === document.version &&
              snapshot.diagnosticKeys.has(
                JSON.stringify([diagnostic.code, start, end]),
              ) &&
              snapshot.sourceHash ===
                createHash("sha256").update(source, "utf8").digest("hex");
            const fix = snapshotIsCurrent
              ? modules.createSafeFixPlan(
                  source,
                  document.fileName,
                  [{ ruleId: diagnostic.code, start, end }],
                  snapshot.config,
                ).fixes[0]
              : undefined;
            if (fix) {
              const fixAction = new vscode.CodeAction(
                fix.title,
                vscode.CodeActionKind.QuickFix,
              );
              fixAction.diagnostics = [diagnostic];
              fixAction.command = {
                command: "cleanser.applyQuickFix",
                title: fix.title,
                arguments: [
                  document.uri,
                  document.version,
                  snapshot.sourceHash,
                  diagnostic.code,
                  start,
                  end,
                ],
              };
              fixAction.isPreferred = true;
              actions.push(fixAction);
            }
            const action = new vscode.CodeAction(
              `Explain Cleanser rule: ${diagnostic.code}`,
              vscode.CodeActionKind.Empty,
            );
            action.command = {
              command: "cleanser.explainRule",
              title: "Explain Cleanser rule",
              arguments: [diagnostic.code, document.uri],
            };
            actions.push(action);
            return actions;
          });
      },
    },
  );
  const rangeFormattingProvider =
    vscode.languages.registerDocumentRangeFormattingEditProvider(
      { scheme: "file" },
      {
        provideDocumentRangeFormattingEdits(document, range) {
          return formatRange(document, range, modules).catch((error) => {
            output.appendLine("Range formatting error: " + error.message);
            return [];
          });
        },
      },
    );
  const command = vscode.commands.registerCommand(
    "cleanser.formatCurrentFile",
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showInformationMessage("Cleanser: no active file.");
        return;
      }
      await formatDocument(editor.document, modules, true);
    },
  );

  const previewCommand = vscode.commands.registerCommand(
    "cleanser.previewCurrentFile",
    async () => {
      const editor = vscode.window.activeTextEditor;
      const document = editor?.document;
      if (
        !document ||
        document.uri.scheme !== "file" ||
        !isSupported(document)
      ) {
        void vscode.window.showInformationMessage(
          "Cleanser: open a supported file to preview formatting.",
        );
        return;
      }
      const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!workspace) return;
      try {
        const config = await modules.loadConfig(workspace.uri.fsPath);
        const relative = path.relative(workspace.uri.fsPath, document.fileName);
        if (
          !config.enabled ||
          !modules.isIncludedPath(relative, config) ||
          !(await modules.isSafeProjectFile(
            workspace.uri.fsPath,
            document.fileName,
          ))
        ) {
          void vscode.window.showInformationMessage(
            "Cleanser: this file is disabled or excluded by project configuration.",
          );
          return;
        }
        const fileConfig = modules.resolveFileConfig(
          config,
          relative.split(path.sep).join("/"),
        );
        const original = document.getText();
        const formatted = await modules.formatSource(
          original,
          document.fileName,
          fileConfig,
        );
        if (formatted === original) {
          void vscode.window.showInformationMessage(
            "Cleanser: this file is already formatted.",
          );
          return;
        }
        const comparison = await modules.compareAstEquivalence(
          original,
          formatted,
          document.fileName,
          fileConfig,
        );
        if (!comparison.equivalent) {
          void vscode.window.showWarningMessage(
            "Cleanser skipped preview because source-equivalence verification failed.",
          );
          output.appendLine("Preview verification failed for " + relative);
          return;
        }

        const previewId = randomUUID();
        const beforeUri = document.uri.with({
          scheme: "cleanser-preview",
          query: `${previewId}:before`,
        });
        const afterUri = document.uri.with({
          scheme: "cleanser-preview",
          query: `${previewId}:after`,
        });
        previewContent.set(beforeUri.toString(), original);
        previewContent.set(afterUri.toString(), formatted);
        await vscode.commands.executeCommand(
          "vscode.diff",
          beforeUri,
          afterUri,
          `Cleanser Preview: ${path.basename(document.fileName)}`,
          { preview: true },
        );
      } catch (error) {
        void vscode.window.showErrorMessage(
          "Cleanser could not preview this file: " + error.message,
        );
      }
    },
  );

  const safeFixesCommand = vscode.commands.registerCommand(
    "cleanser.applySafeFixesCurrentFile",
    async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (
        !document ||
        document.uri.scheme !== "file" ||
        ![
          ".js",
          ".jsx",
          ".ts",
          ".tsx",
          ".mjs",
          ".cjs",
          ".mts",
          ".cts",
        ].includes(path.extname(document.fileName).toLowerCase())
      ) {
        void vscode.window.showInformationMessage(
          "Cleanser: open a supported JavaScript or TypeScript file first.",
        );
        return;
      }
      if (document.isDirty) {
        void vscode.window.showInformationMessage(
          "Cleanser: save this file before applying analyzer fixes.",
        );
        return;
      }
      const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!workspace) return;

      const version = document.version;
      const relative = path.relative(workspace.uri.fsPath, document.fileName);
      const normalized = relative.split(path.sep).join("/");
      try {
        const config = await modules.loadConfig(workspace.uri.fsPath);
        if (
          !config.enabled ||
          !modules.isIncludedPath(normalized, config) ||
          !(await modules.isSafeProjectFile(
            workspace.uri.fsPath,
            document.fileName,
          ))
        ) {
          void vscode.window.showInformationMessage(
            "Cleanser: this file is disabled or excluded by project configuration.",
          );
          return;
        }
        const source = document.getText();
        const diskSource = new TextDecoder("utf-8", { fatal: true }).decode(
          await vscode.workspace.fs.readFile(document.uri),
        );
        if (source !== diskSource) {
          void vscode.window.showInformationMessage(
            "Cleanser: reload or save this file so analysis matches the editor contents.",
          );
          return;
        }

        const findings = await modules.analyzeProject({
          root: workspace.uri.fsPath,
          config,
          changedFiles: [normalized],
        });
        const latestDiskSource = new TextDecoder("utf-8", {
          fatal: true,
        }).decode(await vscode.workspace.fs.readFile(document.uri));
        if (
          document.version !== version ||
          document.isDirty ||
          latestDiskSource !== source
        ) {
          void vscode.window.showInformationMessage(
            "Cleanser: the file changed during analysis; save it and run the command again.",
          );
          return;
        }

        const plan = modules.createSafeFixPlan(
          source,
          document.fileName,
          findings.filter((finding) => finding.filePath === normalized),
          config,
        );
        const manualAssessments = plan.assessments.filter(
          (assessment) => !assessment.fixable,
        );
        for (const assessment of manualAssessments) {
          output.appendLine(
            `Manual review [${assessment.confidence}] ${assessment.ruleId}: ${assessment.reason}`,
          );
        }
        if (plan.fixes.length === 0) {
          void vscode.window.showInformationMessage(
            plan.conflicts.length > 0
              ? `Cleanser: no fixes were applied because ${plan.conflicts.length} overlapping edit conflict(s) require review.`
              : manualAssessments.length > 0
                ? `Cleanser: no automatic fixes are available; ${manualAssessments.length} finding(s) require manual review.`
                : "Cleanser: no safe analyzer fixes are available in this file.",
          );
          return;
        }

        const updatedSource = modules.applySafeFixPlan(source, plan);
        const previewId = randomUUID();
        const beforeUri = document.uri.with({
          scheme: "cleanser-preview",
          query: `${previewId}:before`,
        });
        const afterUri = document.uri.with({
          scheme: "cleanser-preview",
          query: `${previewId}:after`,
        });
        previewContent.set(beforeUri.toString(), source);
        previewContent.set(afterUri.toString(), updatedSource);
        await vscode.commands.executeCommand(
          "vscode.diff",
          beforeUri,
          afterUri,
          `Cleanser Safe Fix Preview: ${path.basename(document.fileName)}`,
          { preview: true },
        );

        const conflictsSummary =
          plan.conflicts.length > 0
            ? ` ${plan.conflicts.length} overlapping conflict(s) were excluded.`
            : "";
        const manualSummary =
          manualAssessments.length > 0
            ? ` ${manualAssessments.length} other finding(s) remain for manual review.`
            : "";
        const applyLabel = `Apply ${plan.fixes.length} safe fix(es)`;
        const choice = await vscode.window.showInformationMessage(
          `Preview ready: ${plan.fixes.length} safe fix(es).${conflictsSummary}${manualSummary} Review the diff before applying.`,
          { modal: true },
          applyLabel,
        );
        if (choice !== applyLabel) {
          output.appendLine(
            `Previewed ${plan.fixes.length} safe fix(es) for ${normalized}; no edits were applied.`,
          );
          return;
        }

        const currentDiskSource = new TextDecoder("utf-8", {
          fatal: true,
        }).decode(await vscode.workspace.fs.readFile(document.uri));
        if (
          document.version !== version ||
          document.isDirty ||
          currentDiskSource !== source ||
          !(await stillAllowed(document, plan)) ||
          document.version !== version ||
          document.isDirty
        ) {
          void vscode.window.showInformationMessage(
            "Cleanser: the file changed while the preview was open. No fixes were applied; run the command again.",
          );
          return;
        }

        const change = changedSpan(source, updatedSource);
        if (change.start === change.end && change.newText === "") return;
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
          document.uri,
          new vscode.Range(
            document.positionAt(change.start),
            document.positionAt(change.end),
          ),
          change.newText,
        );
        const applied = await vscode.workspace.applyEdit(edit);
        if (!applied) {
          throw new Error("VS Code could not apply the safe fixes.");
        }
        output.appendLine(
          `Applied ${plan.fixes.length} safe analyzer fix(es) to ${normalized} after preview.`,
        );
        void vscode.window.showInformationMessage(
          `Cleanser applied ${plan.fixes.length} safe fix(es). Review the unsaved changes before saving.`,
        );
      } catch (error) {
        output.appendLine("Safe-fix command error: " + error.message);
        void vscode.window.showErrorMessage(
          "Cleanser could not apply safe fixes: " + error.message,
        );
      }
    },
  );

  const cleanWorkspaceCommand = vscode.commands.registerCommand(
    "cleanser.cleanWorkspace",
    async () => {
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length === 0) {
        void vscode.window.showInformationMessage(
          "Cleanser: open a workspace folder first.",
        );
        return;
      }
      let cleaned = 0;
      let skipped = 0;
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "Cleanser: Cleaning workspace",
            cancellable: false,
          },
          async (progress) => {
            for (const [index, folder] of folders.entries()) {
              const config = await modules.loadConfig(folder.uri.fsPath);
              if (!config.enabled) continue;
              const results = await modules.cleanProject({
                root: folder.uri.fsPath,
                config,
                write: true,
                onProgress({ completed, total }) {
                  progress.report({
                    message: `${folder.name}: ${completed}/${total} files`,
                    increment: total > 0 ? 100 / folders.length / total : 0,
                  });
                },
              });
              cleaned += results.filter(
                (result) => result.status === "cleaned",
              ).length;
              skipped += results.filter(
                (result) => result.status === "skipped",
              ).length;
              output.appendLine(
                `Workspace ${folder.name}: ${results.length} scanned, ${results.filter((result) => result.status === "cleaned").length} formatted.`,
              );
              if (index < folders.length - 1) {
                progress.report({ message: `Completed ${folder.name}` });
              }
            }
          },
        );
        void vscode.window.showInformationMessage(
          `Cleanser workspace cleanup finished: ${cleaned} formatted, ${skipped} skipped.`,
        );
      } catch (error) {
        output.appendLine("Workspace cleanup error: " + error.message);
        void vscode.window.showErrorMessage(
          "Cleanser could not finish workspace cleanup: " + error.message,
        );
      }
    },
  );

  context.subscriptions.push(
    saveListener,
    activeEditorListener,
    configurationListener,
    closeListener,
    explain,
    applyQuickFixCommand,
    explanationProvider,
    rangeFormattingProvider,
    command,
    previewCommand,
    safeFixesCommand,
    cleanWorkspaceCommand,
  );
  void updateStatus(vscode.window.activeTextEditor);
  output.appendLine(
    "Cleanser is active. Formatting and analysis follow .cleanser.clns.",
  );
}

module.exports = { activate };
