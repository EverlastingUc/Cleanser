#!/usr/bin/env node
import {
  planWorkspaceCleanup,
  applyWorkspaceCleanup,
  restoreWorkspaceCleanup,
} from "./workspace-cleanup.js";
import { createTerminalReview } from "./terminal-ui.js";
import { ruleExamples } from "./rule-explanation.js";
import {
  readBaseline,
  createBaseline,
  baselineFilter,
} from "./diagnostic-baseline.js";
import { replayRun, verifyHistory } from "./run-recovery.js";
import {
  inspectTransaction,
  recoverTransaction,
} from "./transaction-recovery.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  CONFIG_FILE,
  CONFIG_JSON_FILE,
  getConfigFile,
  loadConfig,
} from "./config.js";
import {
  cleanProject,
  withProjectWriteLock,
  collectProjectFiles,
  isIncludedPath,
  isSafeProjectFile,
  previewProject,
} from "./cleaner.js";
import { analyzeProject, listRules } from "./analyzer.js";
import { applyProjectSafeFixes, previewProjectSafeFixes } from "./refactor.js";
import { buildDependencyGraph } from "./dependency-graph.js";
import { inspectSourceAst } from "./ast-explorer.js";
import { auditProject } from "./project-audit.js";
import {
  assertCleanGitWorkingTree,
  commitCleanFiles,
  inspectGit,
  listChangedFiles,
} from "./git-tools.js";
import {
  listBackups,
  restoreBackup,
  restoreHistorySnapshot,
} from "./history.js";
import { listCleanupHistory } from "./cleanup-history.js";
import { startWatcher } from "./watcher.js";
import { setFileApproval, listFileApprovals } from "./approvals.js";
import { approvalStatus, normalizeApprovalPath } from "./approval-policy.js";
import { typecheckProject } from "./typecheck.js";
import { reportProjectMetrics, renderControlFlowGraphs } from "./metrics.js";
import { reportCleanupScore } from "./score.js";
import { verifyDeterministicFormatting } from "./verification.js";
import { runFormatSnapshot } from "./snapshots.js";
import { manageGitHook } from "./hooks.js";
import { createCiConfig } from "./ci.js";
import { runEslint } from "./eslint.js";
import { startLanguageServer } from "./lsp.js";
import { startPlaygroundServer } from "./playground.js";
import {
  migrateConfigFormat,
  migrateConfigVersion,
} from "./config-migration.js";
import { getConfigValue, setConfigValue } from "./config-edit.js";
import { createPullRequestReport } from "./pull-request-report.js";

const SECURITY_RULE =
  /^(?:hardcoded-api-key|hardcoded-password|private-key|suspicious-url|unsafe-eval|unsafe-dynamic-code|unsafe-deserialization|dangerous-shell-command|insecure-http|insecure-random|insecure-file-permissions|weak-cryptography|sql-injection-risk|xss-risk|path-traversal-risk)$/;

const { version: VERSION } = JSON.parse(
  await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
);

function supportsColor() {
  if (process.env.NO_COLOR !== undefined || process.env.FORCE_COLOR === "0") {
    return false;
  }
  return process.env.FORCE_COLOR !== undefined || process.stdout.isTTY;
}

function colorize(value, code) {
  return supportsColor() ? `\u001b[${code}m${value}\u001b[0m` : value;
}

function printStatus(label, message, code, stream = console.log) {
  stream(`${colorize(label, code)}  ${message}`);
}

function printVerboseResult(result) {
  if (!result.verificationMethod) return;
  console.log(
    `      risk=${result.risk} confidence=${result.confidence} verification=${result.verificationMethod}`,
  );
}

export function printHelp(command, print = console.log) {
  const shortHelp = {
    baseline:
      "cleanser baseline (record current findings to suppress known issues)",
    packs:
      "cleanser packs list | show/install/export NAME | publish NAME VERSION | inspect/import FILE | index FILE... | search/remote-show/remote-install/update-check/update URL [NAME@VERSION]",
    adapter:
      "cleanser adapter FILE --trust-adapter=MODULE | cleanser adapter project --trust-adapter=MODULE [--apply]",
    extension:
      "cleanser extension list | inspect/seal FILE | scaffold plugin|adapter NAME",
    "api-docs": "cleanser api-docs (print public TypeScript API reference)",
    symbols: "cleanser symbols (read-only JSON symbol and call information)",
    trends: "cleanser trends [--record] (compare or record quality scores)",
    recover: "cleanser recover [--rollback|--forward|--discard --yes]",
    undo: "cleanser undo FILE --yes | cleanser undo --run=ID --yes",
    redo: "cleanser redo --run=ID --yes",
    hook: "cleanser hook install (alias for pre-commit hook installation)",
    fix: "cleanser fix (alias for clean; see cleanser clean --help)",
  };
  if (Object.hasOwn(shortHelp, command)) {
    print(shortHelp[command]);
    return;
  }
  if (command === "editor" || command === "workspace") {
    print(
      command === "editor"
        ? "cleanser editor setup <jetbrains|neovim|sublime> | cleanser editor install <neovim|sublime> --directory=ABSOLUTE_PATH"
        : "cleanser workspace <list|analyze|audit>",
    );
    return;
  }
  if (["approve", "decline", "status"].includes(command)) {
    print(
      "Usage: cleanser approve <file> [--format] | cleanser decline <file> | cleanser status",
    );
    return;
  }
  if (command === "init") {
    print(`
Cleanser ${VERSION} — initialize a project.

Usage:
  cleanser init

Creates .cleanser.clns in the current directory.
An existing configuration is never overwritten.
`);
    return;
  }

  if (command === "clean" || command === "check" || command === "format") {
    print(`
Cleanser ${VERSION} — ${command === "clean" ? "format project files" : "check formatting"}.

Usage:
  cleanser ${command} [--changed] [--quiet] [--verbose]${command === "clean" ? " [--interactive|--tui] [--allow-dirty] [--commit] [--message=TEXT]" : ""} [--max-files=N] [--max-bytes=N]

${
  command === "clean" || command === "format"
    ? "Formats configured source and web/configuration files in the current project."
    : "Checks configured files without modifying them."
}
Use --changed to limit work to Git changed files.
${command === "clean" ? "Use --interactive for prompts or --tui for full-screen diff review before writing." : ""}
Use --quiet to hide successful file and summary output.
Use --verbose to include risk, confidence, and source-verification details.
Use --allow-dirty to override configured Git working-tree protection for this run.
${command === "clean" ? "Use --commit to create a dedicated commit for cleaned tracked files; it requires a clean Git tree before formatting. Set --message=TEXT to choose the one-line commit message." : ""}
Use --max-files=N and --max-bytes=N to cap a formatting batch.

Both commands require .cleanser.clns in the current directory.
`);
    return;
  }

  if (command === "refactor") {
    print(
      [
        `Cleanser ${VERSION} — preview and safely apply analyzer refactorings across a project.`,
        "",
        "Usage:",
        "  cleanser refactor [--changed] [--apply]",
        "",
        "By default this command is read-only and prints unified diffs for eligible fixes.",
        "Use --apply to request an interactive, all-files transaction. You must type APPLY",
        "after reviewing the complete preview. Original files are backed up first.",
        "Overlapping or uncertain changes remain for manual review.",
      ].join("\n"),
    );
    return;
  }

  if (command === "preview") {
    print(
      [
        `Cleanser ${VERSION} — preview formatting changes without writing files.`,
        "",
        "Usage:",
        "  cleanser preview [--changed] [--verbose]",
      ].join("\n"),
    );
    return;
  }

  if (command === "watch") {
    print(
      [
        `Cleanser ${VERSION} — watch project files for formatting changes.`,
        "",
        "Usage:",
        "  cleanser watch [--check] [--quiet] [--verbose]",
        "",
        "Formatting uses the configured backup and atomic-write protections. Press Ctrl+C to stop.",
      ].join("\n"),
    );
    return;
  }

  if (command === "analyze") {
    print(`\nCleanser ${VERSION} — deterministic source analysis.

Usage:
  cleanser analyze [--format=json|ndjson] [--changed] [--cache] [--trust-plugin=MODULE] [--bounded]

Explicitly trusted modules execute with your permissions.

Reports rule findings without modifying source files. JSON output is stable and
includes file, rule, severity, message, and source location.
`);
    return;
  }

  if (command === "rules") {
    print(`\nCleanser ${VERSION} — list built-in analysis rules.

Usage:
  cleanser rules

Prints each rule ID, severity, and description.
`);
    return;
  }

  if (command === "graph") {
    print(
      [
        `Cleanser ${VERSION} — inspect local module dependencies.`,
        "",
        "Usage:",
        "  cleanser graph [--format=tree|mermaid|json|callgraph|cfg]",
        "",
        "Reads configured JavaScript and TypeScript files without changing them.",
      ].join("\n"),
    );
    return;
  }

  if (command === "explain") {
    print(
      [
        `Cleanser ${VERSION} — explain a built-in rule.`,
        "",
        "Usage:",
        "  cleanser explain <rule-id>",
        "",
        'Run "cleanser rules" to list available rule IDs.',
      ].join("\n"),
    );
    return;
  }

  if (command === "report") {
    print(
      [
        `Cleanser ${VERSION} — report project findings.`,
        "",
        "Usage:",
        "  cleanser report [--format=markdown|json|csv|html|sarif]",
        "",
        "Reports deterministic JS/TS findings without changing source files.",
      ].join("\n"),
    );
    return;
  }

  if (command === "pr-report") {
    print(
      [
        `Cleanser ${VERSION} — summarize formatting and findings against a Git base.`,
        "",
        "Usage:",
        "  cleanser pr-report --base=<branch-or-revision> [--format=markdown|json]",
        "",
        "Reads committed paths between the base and HEAD; it does not edit files or post to a hosting service.",
      ].join("\n"),
    );
    return;
  }

  if (command === "metrics") {
    print(
      [
        `Cleanser ${VERSION} — report deterministic JavaScript and TypeScript metrics.`,
        "",
        "Usage:",
        "  cleanser metrics [--format=json] [--changed]",
        "",
        "Reports per-file and per-function complexity, exact same-file duplication, dependencies, and a documented maintainability-index approximation.",
      ].join("\n"),
    );
    return;
  }

  if (command === "score") {
    print(
      [
        `Cleanser ${VERSION} — calculate a read-only cleanup score.`,
        "",
        "Usage:",
        "  cleanser score [--format=json] [--changed]",
        "",
        "Combines formatting debt with built-in JS/TS findings; it never edits files.",
      ].join("\n"),
    );
    return;
  }

  if (command === "verify") {
    print(
      [
        `Cleanser ${VERSION} — verify formatter output determinism.`,
        "",
        "Usage:",
        "  cleanser verify [--format=json] [--compiler]",
        "",
        "Checks repeatability, idempotence and source equivalence. --compiler compares compiler/parser output using bundled and installed local tools, with temporary outputs only.",
      ].join("\n"),
    );
    return;
  }

  if (command === "regression") {
    print(
      "Usage: cleanser regression [--baseline=NAME] [--create] [--format=json]\nCompare formatted output and diagnostics. --create records a new immutable baseline.",
    );
    return;
  }
  if (command === "snapshot") {
    print(
      [
        `Cleanser ${VERSION} — compare formatted output with a saved snapshot.`,
        "",
        "Usage:",
        "  cleanser snapshot [--update] [--format=json]",
        "",
        "Use --update to create or refresh .cleanser-snapshot.json. The default command checks the snapshot without changing source files.",
      ].join("\n"),
    );
    return;
  }

  if (command === "hooks") {
    print(
      [
        `Cleanser ${VERSION} — manage optional Git formatting hooks.`,
        "",
        "Usage:",
        "  cleanser hooks install <pre-commit|pre-push>",
        "  cleanser hooks uninstall <pre-commit|pre-push>",
        "  cleanser hooks status <pre-commit|pre-push>",
        "",
        "Hooks run read-only formatting checks and never stage or rewrite files.",
      ].join("\n"),
    );
    return;
  }

  if (command === "ci") {
    print(
      [
        `Cleanser ${VERSION} — create a CI starter configuration.`,
        "",
        "Usage:",
        "  cleanser ci init <gitlab|bitbucket>",
        "",
        "Generated files run the repository tests and Cleanser check command. Existing CI files are never overwritten.",
      ].join("\n"),
    );
    return;
  }

  if (command === "eslint") {
    print(
      [
        `Cleanser ${VERSION} — run the project's installed ESLint.`,
        "",
        "Usage:",
        "  cleanser eslint [--format=json]",
        "",
        "Runs ESLint locally without installing dependencies, changing files, or sending results to a service.",
      ].join("\n"),
    );
    return;
  }

  if (command === "lsp") {
    print(
      [
        `Cleanser ${VERSION} — start the Language Server Protocol formatter.`,
        "",
        "Usage:",
        "  cleanser lsp",
        "",
        "Connect an editor to this command with the project root as the LSP workspace. Formatting changes are checked for source equivalence before they are returned.",
      ].join("\n"),
    );
    return;
  }

  if (command === "playground") {
    print(
      [
        `Cleanser ${VERSION} — start the local formatting playground.`,
        "",
        "Usage:",
        "  cleanser playground [--port=N]",
        "",
        "Serves a loopback-only editor for JavaScript, TypeScript, JSON, CSS, HTML, YAML, and Markdown. Input is formatted in memory and project files are not changed.",
      ].join("\n"),
    );
    return;
  }

  if (command === "security") {
    print(
      [
        `Cleanser ${VERSION} — report security-focused code findings.`,
        "",
        "Usage:",
        "  cleanser security [--format=markdown|json|csv|html|sarif] [--changed]",
        "",
        "Runs local static checks and emits only security rule findings.",
      ].join("\n"),
    );
    return;
  }

  if (command === "doctor") {
    print(
      [
        `Cleanser ${VERSION} — inspect the current project setup.`,
        "",
        "Usage:",
        "  cleanser doctor",
        "",
        "Validates the project configuration and reports the supported file count.",
      ].join("\n"),
    );
    return;
  }

  if (command === "typecheck") {
    print(
      [
        `Cleanser ${VERSION} — run TypeScript project checks without emitting files.`,
        "",
        "Usage:",
        "  cleanser typecheck [--format=json]",
        "",
        "Reads tsconfig.json, reports TypeScript compiler diagnostics, and never emits project output.",
      ].join("\n"),
    );
    return;
  }

  if (command === "workspace-clean" || command === "workspace-restore") {
    print(
      command === "workspace-clean"
        ? "Usage: cleanser workspace-clean [--format=json]\n       cleanser workspace-clean --apply (--interactive | --approve=PATH ...)"
        : "Usage: cleanser workspace-restore --run=ID --apply",
    );
    return;
  }
  if (command === "audit") {
    print(
      [
        `Cleanser ${VERSION} — inspect project files, npm dependencies, and cleanup candidates.`,
        "",
        "Usage:",
        "  cleanser audit [--format=json] [--check-link=HTTPS_URL]",
        "",
        "Read-only scan for empty, temporary, backup, log, build, and duplicate configuration files.",
      ].join("\n"),
    );
    return;
  }

  if (command === "config") {
    print(
      [
        `Cleanser ${VERSION} — show the effective project configuration.`,
        "",
        "Usage:",
        "  cleanser config",
        "  cleanser config migrate --to=<clns|json>\n  cleanser config migrate --to-version=1\n  cleanser config diagnose\n  cleanser config share",
        "  cleanser config get <key>",
        "  cleanser config set <key> <value>",
        "",
        "Prints the validated configuration and safe defaults as JSON. Migration converts between .cleanser.clns and .cleanser.json without discarding settings.",
      ].join("\n"),
    );
    return;
  }

  if (command === "ast") {
    print(
      [
        `Cleanser ${VERSION} — inspect a JavaScript or TypeScript AST.`,
        "",
        "Usage:",
        "  cleanser ast <file>",
        "",
        "Prints a bounded, deterministic syntax-tree view as JSON. Project code is not executed or changed.",
      ].join("\n"),
    );
    return;
  }

  if (command === "git") {
    print(
      [
        `Cleanser ${VERSION} — inspect Git data without changing the repository.`,
        "",
        "Usage:",
        "  cleanser git status",
        "  cleanser git changed [--staged]",
        "  cleanser git diff",
        "  cleanser git lines [--staged]",
        "  cleanser git conflicts",
        "  cleanser git compare <branch-or-revision>",
        "  cleanser git history <file>",
        "  cleanser git blame <file>",
      ].join("\n"),
    );
    return;
  }

  if (command === "history") {
    print(
      [
        `Cleanser ${VERSION} — list formatter backups.`,
        "",
        "Usage:",
        "  cleanser history",
        "  cleanser history --runs",
        "  cleanser history --verify",
        "  cleanser undo --run=ID --yes",
        "  cleanser redo --run=ID --yes",
        "",
        "Lists first-original backups, or timestamped per-run cleanup snapshots.",
      ].join("\n"),
    );
    return;
  }

  if (command === "restore") {
    print(
      [
        `Cleanser ${VERSION} — restore an original formatter backup.`,
        "",
        "Usage:",
        "  cleanser restore <file> --yes",
        "  cleanser restore <file> --run=<id> [--version=original|formatted] --yes",
        "",
        "Restores the first-original backup or a verified snapshot from one cleanup run.",
      ].join("\n"),
    );
    return;
  }

  print(`
Cleanser ${VERSION} — offline formatting and static analysis.

Usage:
  cleanser init       Create a starter .cleanser.clns file
  cleanser clean      Format supported files in this project
  cleanser format     Alias for clean
  cleanser fix        Alias for clean
  cleanser check      Find files that need formatting (read-only)
  cleanser preview    Show formatting diffs without writing files
  cleanser watch      Format or check files when they change
  cleanser baseline   Record current analysis findings
  cleanser approve    Enable automatic formatting for a file
  cleanser decline    Disable automatic formatting for a file
  cleanser status     List file approval decisions
  cleanser analyze    Report deterministic code findings
  cleanser refactor   Preview or explicitly apply safe analyzer refactorings
  cleanser packs      List, install or explicitly query rule registries
  cleanser adapter    Preview FILE --trust-adapter=MODULE
  cleanser extension List, inspect or scaffold trusted extensions
  cleanser editor     Generate editor client setup
  cleanser workspace  Inspect package-local workspace projects
  cleanser api-docs   Print the public TypeScript API reference in Markdown
  cleanser symbols    Export scopes, symbols, calls and class relationships as JSON
  cleanser metrics    Report complexity, duplication, and maintainability metrics
  cleanser trends     Compare latest scores or save a sample with --record
  cleanser score      Report a read-only formatting and analysis score
  cleanser verify     Verify deterministic formatter output (read-only)
  cleanser regression Compare formatted output and diagnostics with a named baseline
  cleanser snapshot   Check or update formatted output snapshots
  cleanser hook       Install pre-commit hook (alias)
  cleanser hooks      Install or remove Git formatting checks
  cleanser ci         Generate a GitLab or Bitbucket CI starter
  cleanser eslint     Run the locally installed ESLint (read-only)
  cleanser lsp        Start the Language Server Protocol formatter
  cleanser playground Open a local interactive formatting playground
  cleanser typecheck  Run TypeScript project checks without emitting files
  cleanser graph      Show local module dependencies
  cleanser explain    Explain one built-in rule
  cleanser report     Report project findings as Markdown, JSON, CSV, HTML, or SARIF
  cleanser pr-report  Summarize formatting and findings against a Git base
  cleanser security   Report security-focused static findings
  cleanser ast        Inspect a JavaScript or TypeScript syntax tree
  cleanser doctor     Validate project configuration and setup
  cleanser config     Show the effective project configuration
  cleanser workspace-clean    Preview or approve workspace cleanup
  cleanser workspace-restore  Restore a workspace cleanup run
  cleanser audit      Inspect project files and dependencies (read-only)
  cleanser git        Inspect status, changes, diffs, history, and blame
  cleanser history    List and verify formatter backups and snapshots
  cleanser recover    Inspect or resolve an interrupted write transaction
  cleanser restore    Restore a backed-up file with explicit confirmation
  cleanser undo       Undo a cleanup run (--run=ID --yes) or restore one backup
  cleanser redo       Reapply a verified cleanup run (--run=ID --yes)
  cleanser rules      List the built-in analysis rules
  cleanser --version  Print the installed version
  cleanser --help     Show help

Run "cleanser <command> --help" for command details.
`);
}

function parseArguments(args) {
  // Normalize documented aliases before validating options.
  args = args.map((arg) => (arg === "--changed-only" ? "--changed" : arg));
  if (args[0] === "clean" && args.includes("--dry-run")) {
    args = ["preview", ...args.slice(1).filter((arg) => arg !== "--dry-run")];
  }
  const [inputCommand = "help", ...options] = args;
  if (inputCommand === "extension") {
    if (options.length === 1 && ["--help", "-h"].includes(options[0]))
      return { command: "extension", help: true };
    if (
      (options.length === 1 && options[0] === "list") ||
      (options.length === 2 && ["inspect", "seal"].includes(options[0])) ||
      (options.length === 3 && options[0] === "scaffold")
    )
      return { command: "extension", args: options };
    throw new Error(
      "Expected extension list, inspect/seal FILE or scaffold plugin|adapter NAME.",
    );
  }
  if (inputCommand === "editor" || inputCommand === "workspace") {
    if (options.length === 1 && ["--help", "-h"].includes(options[0]))
      return { command: inputCommand, help: true };
    if (
      inputCommand === "editor" &&
      options.length === 3 &&
      options[0] === "install" &&
      ["neovim", "sublime"].includes(options[1]) &&
      options[2].startsWith("--directory=")
    )
      return { command: inputCommand, args: options };
    if (
      inputCommand === "editor" &&
      options.length === 2 &&
      options[0] === "setup" &&
      ["jetbrains", "neovim", "sublime"].includes(options[1])
    )
      return { command: inputCommand, args: options };
    if (
      inputCommand === "workspace" &&
      options.length === 1 &&
      ["list", "analyze", "audit"].includes(options[0])
    )
      return { command: inputCommand, args: options };
    throw new Error(
      "Expected editor setup <client> or workspace list|analyze|audit.",
    );
  }
  if (inputCommand === "analyze" && options.includes("--bounded")) {
    if (
      options.some(
        (o) =>
          !["--bounded", "--changed", "--format=json", "--json"].includes(o),
      ) ||
      new Set(options).size !== options.length
    )
      throw new Error(
        "Expected analyze --bounded [--changed] [--format=json].",
      );
    return {
      command: "bounded-analysis",
      changedOnly: options.includes("--changed"),
    };
  }
  if (
    inputCommand === "config" &&
    options.length === 1 &&
    options[0] === "share"
  )
    return { command: "config", configShare: true };
  if (
    inputCommand === "config" &&
    options.length === 1 &&
    options[0] === "diagnose"
  )
    return { command: "config", configDiagnose: true };
  if (inputCommand === "workspace-clean") {
    if (options.length === 1 && ["--help", "-h"].includes(options[0]))
      return { command: inputCommand, help: true };
    const apply = options.includes("--apply");
    const interactive = options.includes("--interactive");
    const json = options.includes("--format=json");
    const approved = options
      .filter((o) => o.startsWith("--approve="))
      .map((o) => o.slice(10));
    if (
      new Set(options).size !== options.length ||
      options.some(
        (o) =>
          !["--apply", "--interactive", "--format=json"].includes(o) &&
          !o.startsWith("--approve="),
      ) ||
      (apply && (json || interactive === approved.length > 0)) ||
      (!apply && (interactive || approved.length)) ||
      approved.some((p) => !p)
    )
      throw new Error(
        "Expected workspace-clean [--format=json] or --apply (--interactive | --approve=PATH ...).",
      );
    return {
      command: inputCommand,
      workspaceApply: apply,
      workspaceInteractive: interactive,
      workspaceApproved: approved,
      json,
    };
  }
  if (inputCommand === "workspace-restore") {
    if (options.length === 1 && ["--help", "-h"].includes(options[0]))
      return { command: inputCommand, help: true };
    const run = options.find((o) => o.startsWith("--run="));
    if (options.length !== 2 || !options.includes("--apply") || !run)
      throw new Error("Expected workspace-restore --run=ID --apply.");
    return { command: inputCommand, workspaceRun: run.slice(6) };
  }
  if (inputCommand === "baseline") {
    if (
      options.length &&
      !(options.length === 1 && ["--help", "-h"].includes(options[0]))
    )
      throw new Error("Expected cleanser baseline");
    return { command: "baseline", help: options.length > 0 };
  }
  if (
    inputCommand === "hook" &&
    options[0] === "install" &&
    options.length === 1
  )
    return { command: "hooks", hookAction: "install", hookName: "pre-commit" };
  if (["packs", "adapter"].includes(inputCommand)) {
    if (options.length === 1 && ["-h", "--help"].includes(options[0]))
      return { command: inputCommand, help: true };
    if (
      inputCommand === "adapter" &&
      (![2, 3].includes(options.length) ||
        !options[1].startsWith("--trust-adapter=") ||
        (options.length === 3 &&
          (options[0] !== "project" || options[2] !== "--apply")))
    )
      throw new Error("Expected adapter FILE --trust-adapter=MODULE");
    return { command: inputCommand, args: options };
  }
  if (
    inputCommand === "analyze" &&
    options.some(
      (o) => o.startsWith("--trust-plugin=") || o === "--format=ndjson",
    )
  ) {
    const plugins = options.filter((o) => o.startsWith("--trust-plugin="));
    const rest = options.filter((o) => !o.startsWith("--trust-plugin="));
    if (
      plugins.length > 1 ||
      plugins[0] === "--trust-plugin=" ||
      rest.filter((o) => o !== "--changed").length > 1 ||
      new Set(rest).size !== rest.length ||
      rest.some(
        (o) =>
          !["--format=ndjson", "--json", "--format=json", "--changed"].includes(
            o,
          ),
      )
    )
      throw new Error("Invalid analysis options.");
    return {
      command: "analyze",
      changedOnly: rest.includes("--changed"),
      plugin: plugins[0]?.slice("--trust-plugin=".length),
      format: rest.includes("--format=ndjson")
        ? "ndjson"
        : rest.some((o) => o.includes("json"))
          ? "json"
          : "text",
    };
  }
  if (inputCommand === "trends") {
    if (
      options.length > 1 ||
      (options.length === 1 &&
        !["--record", "--help", "-h"].includes(options[0]))
    )
      throw new Error("Expected trends [--record]");
    return {
      command: "trends",
      record: options[0] === "--record",
      help: ["--help", "-h"].includes(options[0]),
    };
  }
  if (inputCommand === "api-docs") {
    if (
      options.length > 1 ||
      (options.length === 1 && !["--help", "-h"].includes(options[0]))
    )
      throw new Error("Expected cleanser api-docs");
    return { command: "api-docs", help: !!options.length };
  }
  if (
    inputCommand === "audit" &&
    options.some((o) => o.startsWith("--check-link="))
  ) {
    const urls = options.filter((o) => o.startsWith("--check-link="));
    if (
      urls.length !== 1 ||
      options.length > 2 ||
      options.some((o) => o !== urls[0] && o !== "--format=json")
    )
      throw new Error("Select one HTTPS documentation link.");
    return {
      command: "audit",
      checkLink: urls[0].slice("--check-link=".length),
      json: options.includes("--format=json"),
    };
  }
  if (inputCommand === "regression") {
    if (options.length === 1 && ["--help", "-h"].includes(options[0]))
      return { command: inputCommand, help: true };
    const names = options.filter((o) => o.startsWith("--baseline="));
    if (
      names.length > 1 ||
      new Set(options).size !== options.length ||
      options.some((o) => !["--format=json", "--create", ...names].includes(o))
    )
      throw new Error(
        "Expected cleanser regression [--baseline=NAME] [--create] [--format=json]",
      );
    return {
      command: inputCommand,
      baseline: names[0]?.slice(11),
      create: options.includes("--create"),
      json: options.includes("--format=json"),
    };
  }
  if (inputCommand === "symbols") {
    if (
      (options.length && !["--help", "-h"].includes(options[0])) ||
      options.length > 1
    )
      throw new Error("Expected cleanser symbols");
    return { command: "symbols", help: !!options.length };
  }
  if (inputCommand === "recover") {
    const modes = ["--rollback", "--forward", "--discard"];
    const chosen = options.filter((option) => modes.includes(option));
    const unknown = options.filter(
      (option) => !modes.includes(option) && option !== "--yes",
    );
    if (
      unknown.length > 0 ||
      chosen.length > 1 ||
      (chosen.length === 1 && !options.includes("--yes")) ||
      (chosen.length === 0 && options.length > 0)
    )
      throw new Error(
        "Expected cleanser recover [--rollback|--forward|--discard --yes]",
      );
    return {
      command: "recover",
      recoverMode: chosen[0]?.slice(2),
    };
  }
  if (
    inputCommand === "history" &&
    options.length === 1 &&
    options[0] === "--verify"
  )
    return { command: "history", verifyRuns: true };
  if (
    inputCommand === "redo" ||
    (inputCommand === "undo" &&
      options.some((o) => o.startsWith("--run=")) &&
      options.every((o) => o.startsWith("--")))
  ) {
    if (options.length === 1 && ["--help", "-h"].includes(options[0]))
      return { command: "history", help: true };
    const run = options.find((o) => o.startsWith("--run="))?.slice(6);
    if (!run || options.length !== 2 || !options.includes("--yes"))
      throw new Error("Expected " + inputCommand + " --run=ID --yes");
    return { command: inputCommand, replay: run };
  }
  const command =
    inputCommand === "format" || inputCommand === "fix"
      ? "clean"
      : inputCommand === "undo"
        ? "restore"
        : inputCommand;
  const help = options.length === 1 && ["--help", "-h"].includes(options[0]);
  if (["approve", "decline", "status"].includes(command)) {
    if (help) return { command, help };
    const valid =
      command === "status"
        ? options.length === 0
        : Boolean(options[0] && !options[0].startsWith("--")) &&
          (options.length === 1 ||
            (command === "approve" &&
              options.length === 2 &&
              options[1] === "--format"));
    if (!valid)
      throw new Error(
        `Invalid arguments for cleanser ${command}. Run "cleanser ${command} --help".`,
      );
    return {
      command,
      approvalFile: options[0],
      formatApproved: options[1] === "--format",
    };
  }
  const supportedOptions =
    command === "clean" || command === "check"
      ? [
          "--changed",
          "--quiet",
          "--verbose",
          ...(command === "clean" ? ["--allow-dirty"] : []),
          ...(command === "clean" ? ["--interactive", "--tui"] : []),
          ...(command === "clean" ? ["--commit"] : []),
        ]
      : command === "refactor"
        ? ["--changed", "--apply"]
        : command === "preview"
          ? ["--changed", "--verbose"]
          : command === "watch"
            ? ["--check", "--quiet", "--verbose"]
            : command === "verify"
              ? ["--format=json", "--compiler"]
              : command === "snapshot"
                ? ["--update", "--format=json"]
                : command === "hooks"
                  ? []
                  : command === "eslint"
                    ? ["--format=json"]
                    : command === "lsp"
                      ? []
                      : command === "playground"
                        ? []
                        : command === "config"
                          ? ["--to=clns", "--to=json"]
                          : command === "pr-report"
                            ? ["--format=json", "--format=markdown"]
                            : command === "analyze" ||
                                command === "metrics" ||
                                command === "score" ||
                                command === "report" ||
                                command === "security"
                              ? [
                                  ...(command === "metrics" ||
                                  command === "score"
                                    ? ["--format=json"]
                                    : [
                                        "--format=json",
                                        "--format=markdown",
                                        "--format=csv",
                                        "--format=html",
                                        "--format=sarif",
                                      ]),
                                  "--changed",
                                  ...(command === "analyze"
                                    ? ["--json", "--cache"]
                                    : []),
                                ]
                              : command === "graph"
                                ? [
                                    "--format=tree",
                                    "--format=mermaid",
                                    "--format=json",
                                    "--format=callgraph",
                                    "--format=cfg",
                                  ]
                                : command === "audit"
                                  ? ["--format=json", "--json"]
                                  : command === "typecheck"
                                    ? ["--format=json", "--json"]
                                    : [];
  const explainRule = command === "explain" && options.length === 1;
  const astFile = command === "ast" && options.length === 1;
  const gitAction = command === "git" ? options[0] : undefined;
  const gitValue = command === "git" ? options[1] : undefined;
  const gitArgumentsValid =
    command !== "git" ||
    (gitAction === "status" && options.length === 1) ||
    (gitAction === "changed" &&
      (options.length === 1 ||
        (options.length === 2 && gitValue === "--staged"))) ||
    (gitAction === "diff" && options.length === 1) ||
    (gitAction === "lines" &&
      (options.length === 1 ||
        (options.length === 2 && gitValue === "--staged"))) ||
    (gitAction === "conflicts" && options.length === 1) ||
    ((gitAction === "compare" ||
      gitAction === "history" ||
      gitAction === "blame") &&
      options.length === 2);
  const historyArgumentsValid =
    command !== "history" ||
    options.length === 0 ||
    (options.length === 1 && options[0] === "--runs");
  const restoreRunOptions = options.filter((option) =>
    option.startsWith("--run="),
  );
  const restoreVersionOptions = options.filter((option) =>
    option.startsWith("--version="),
  );
  const restoreArgumentsValid =
    command !== "restore" ||
    options.length === 1 ||
    (options.length >= 2 &&
      options[0].trim() !== "" &&
      options.filter((option) => option === "--yes").length === 1 &&
      options.every(
        (option, index) =>
          (index === 0 && !option.startsWith("--")) ||
          option === "--yes" ||
          /^--run=[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
            option,
          ) ||
          /^--version=(?:original|formatted)$/u.test(option),
      ) &&
      restoreRunOptions.length <= 1 &&
      restoreVersionOptions.length <= 1 &&
      (restoreRunOptions.length === 1 || restoreVersionOptions.length === 0));
  const actionArgumentsValid =
    gitArgumentsValid && historyArgumentsValid && restoreArgumentsValid;
  const analysisOptionsValid =
    (command === "analyze" || command === "report" || command === "security") &&
    options.length <= 3 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length &&
    options.filter((option) => !["--changed", "--cache"].includes(option))
      .length <= 1;
  const metricsOptionsValid =
    command === "metrics" &&
    options.length <= 2 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const scoreOptionsValid =
    command === "score" &&
    options.length <= 2 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const verifyOptionsValid =
    command === "verify" &&
    options.length <= 2 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const pullRequestReportOptionsValid =
    command === "pr-report" &&
    options.length >= 1 &&
    options.length <= 2 &&
    options.every(
      (option) =>
        supportedOptions.includes(option) ||
        /^--base=[A-Za-z0-9][A-Za-z0-9._/-]*(?:[~^][0-9]*)?$/.test(option),
    ) &&
    options.filter((option) => option.startsWith("--base=")).length === 1 &&
    new Set(options).size === options.length;
  const fileLimitOptions = options.filter((option) =>
    option.startsWith("--max-files="),
  );
  const byteLimitOptions = options.filter((option) =>
    option.startsWith("--max-bytes="),
  );
  const numericLimitsValid =
    fileLimitOptions.length <= 1 &&
    byteLimitOptions.length <= 1 &&
    [...fileLimitOptions, ...byteLimitOptions].every((option) => {
      const value = Number(option.slice(option.indexOf("=") + 1));
      return Number.isSafeInteger(value) && value >= 0;
    });
  const basicOptionsValid =
    numericLimitsValid &&
    (command === "clean" || command === "check") &&
    options.length <= 9 &&
    !(options.includes("--quiet") && options.includes("--verbose")) &&
    !(options.includes("--interactive") && options.includes("--tui")) &&
    !(
      options.includes("--commit") &&
      (options.includes("--allow-dirty") || options.includes("--changed"))
    ) &&
    !(
      options.some((option) => option.startsWith("--message=")) &&
      !options.includes("--commit")
    ) &&
    !options.some(
      (option) =>
        option.startsWith("--message=") &&
        !/(?=.*\S).{1,200}$/u.test(option.slice("--message=".length)),
    ) &&
    options.every(
      (option) =>
        supportedOptions.includes(option) ||
        /^--message=.{1,200}$/u.test(option) ||
        /^--max-(?:files|bytes)=\d+$/.test(option),
    ) &&
    new Set(options).size === options.length;
  const watchOptionsValid =
    command === "watch" &&
    options.length <= 3 &&
    !(options.includes("--quiet") && options.includes("--verbose")) &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const previewOptionsValid =
    command === "preview" &&
    options.length <= 2 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const refactorOptionsValid =
    command === "refactor" &&
    options.length <= 2 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const genericOptionsValid =
    ["git", "history", "restore"].includes(command) ||
    (options.length === 1 && supportedOptions.includes(options[0]));
  const snapshotOptionsValid =
    command === "snapshot" &&
    options.length <= 2 &&
    options.every((option) => supportedOptions.includes(option)) &&
    new Set(options).size === options.length;
  const hooksOptionsValid =
    command === "hooks" &&
    options.length === 2 &&
    ["install", "uninstall", "status"].includes(options[0]) &&
    ["pre-commit", "pre-push"].includes(options[1]);
  const ciOptionsValid =
    command === "ci" &&
    options.length === 2 &&
    options[0] === "init" &&
    ["gitlab", "bitbucket"].includes(options[1]);
  const eslintOptionsValid =
    command === "eslint" &&
    options.length <= 1 &&
    options.every((option) => supportedOptions.includes(option));
  const lspOptionsValid = command === "lsp" && options.length === 0;
  const playgroundOptionsValid =
    command === "playground" &&
    options.length <= 1 &&
    options.every((option) => /^--port=\d+$/.test(option)) &&
    new Set(options).size === options.length &&
    (!options[0] || Number(options[0].slice("--port=".length)) <= 65535);
  const configEditValid =
    command === "config" &&
    ((options[0] === "get" &&
      options.length === 2 &&
      !options[1].startsWith("-")) ||
      (options[0] === "set" &&
        options.length === 3 &&
        !options[1].startsWith("-") &&
        !options[2].startsWith("-")));
  const configMigrationValid =
    command === "config" &&
    options.length === 2 &&
    options[0] === "migrate" &&
    ["--to=clns", "--to=json", "--to-version=1"].includes(options[1]);
  const commandOptionsValid =
    actionArgumentsValid &&
    (command === "analyze" || command === "report" || command === "security"
      ? analysisOptionsValid
      : command === "metrics"
        ? metricsOptionsValid
        : command === "score"
          ? scoreOptionsValid
          : command === "verify"
            ? verifyOptionsValid
            : command === "pr-report"
              ? pullRequestReportOptionsValid
              : command === "snapshot"
                ? snapshotOptionsValid
                : command === "hooks"
                  ? hooksOptionsValid
                  : command === "ci"
                    ? ciOptionsValid
                    : command === "eslint"
                      ? eslintOptionsValid
                      : command === "lsp"
                        ? lspOptionsValid
                        : command === "playground"
                          ? playgroundOptionsValid
                          : command === "config"
                            ? options.length === 0 ||
                              configMigrationValid ||
                              configEditValid
                            : command === "clean" || command === "check"
                              ? basicOptionsValid
                              : command === "watch"
                                ? watchOptionsValid
                                : command === "preview"
                                  ? previewOptionsValid
                                  : command === "refactor"
                                    ? refactorOptionsValid
                                    : genericOptionsValid);
  if (
    options.length > 0 &&
    !help &&
    !explainRule &&
    !astFile &&
    !commandOptionsValid
  ) {
    throw new Error(
      `Unexpected argument(s): ${options.join(" ")}. Run "cleanser --help".`,
    );
  }
  return {
    command,
    help,
    json: options.includes("--json") || options.includes("--format=json"),
    format: options
      .find((option) => option.startsWith("--format="))
      ?.replace("--format=", ""),
    changedOnly: options.includes("--changed"),
    cache: command === "analyze" && options.includes("--cache"),
    applyRefactors: command === "refactor" && options.includes("--apply"),
    verbose: options.includes("--verbose"),
    interactive: command === "clean" && options.includes("--interactive"),
    tui: command === "clean" && options.includes("--tui"),
    allowDirty: command === "clean" && options.includes("--allow-dirty"),
    commitCleanup: command === "clean" && options.includes("--commit"),
    commitMessage: options
      .find((option) => option.startsWith("--message="))
      ?.slice("--message=".length),
    updateSnapshot: command === "snapshot" && options.includes("--update"),
    compilerOutput: command === "verify" && options.includes("--compiler"),
    playgroundPort: options.some((option) => option.startsWith("--port="))
      ? Number(options.find((option) => option.startsWith("--port="))?.slice(7))
      : undefined,
    pullRequestBase: options
      .find((option) => option.startsWith("--base="))
      ?.slice("--base=".length),
    hookAction: command === "hooks" ? options[0] : undefined,
    hookName: command === "hooks" ? options[1] : undefined,
    ciProvider: command === "ci" ? options[1] : undefined,
    configEdit: configEditValid ? options : undefined,
    configSchemaMigration:
      options[0] === "migrate" && options[1] === "--to-version=1",
    configMigrationTo:
      command === "config" && options[0] === "migrate"
        ? options[1]?.slice("--to=".length)
        : undefined,
    limits: {
      ...(options.some((option) => option.startsWith("--max-files="))
        ? {
            maxFiles: Number(
              options
                .find((option) => option.startsWith("--max-files="))
                ?.slice(12),
            ),
          }
        : {}),
      ...(options.some((option) => option.startsWith("--max-bytes="))
        ? {
            maxBytes: Number(
              options
                .find((option) => option.startsWith("--max-bytes="))
                ?.slice(12),
            ),
          }
        : {}),
    },
    watchCheckOnly: command === "watch" && options.includes("--check"),
    quiet: options.includes("--quiet"),
    ruleId: explainRule ? options[0] : undefined,
    filePath: astFile ? options[0] : undefined,
    gitAction,
    gitValue,
    restoreFile: command === "restore" ? options[0] : undefined,
    restoreConfirmed: command === "restore" && options.includes("--yes"),
    restoreRunId:
      command === "restore"
        ? options.find((option) => option.startsWith("--run="))?.slice(6)
        : undefined,
    restoreVersion:
      command === "restore"
        ? (options
            .find((option) => option.startsWith("--version="))
            ?.slice(10) ?? "original")
        : "original",
    historyRuns: command === "history" && options[0] === "--runs",
  };
}

function renderFindings(findings, format, title = "Cleanser analysis report") {
  if (format === "json") return JSON.stringify(findings, null, 2);

  const headers = ["file", "line", "column", "severity", "rule", "message"];
  const rows = findings.map((finding) => [
    finding.filePath,
    finding.line,
    finding.column,
    finding.severity,
    finding.ruleId,
    finding.message,
  ]);

  if (format === "csv") {
    const encode = (value) => `"${String(value).replaceAll('"', '""')}"`;
    return [headers, ...rows]
      .map((row) => row.map(encode).join(","))
      .join("\n");
  }

  if (format === "sarif") {
    return renderSarif(findings);
  }

  if (format === "html") {
    const escapeHtml = (value) =>
      String(value).replace(/[&<>"']/g, (character) => {
        const entities = {
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        };
        return entities[character];
      });
    const body = rows
      .map(
        (row) =>
          `      <tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`,
      )
      .join("\n");
    const head = headers
      .map((header) => `<th scope="col">${header}</th>`)
      .join("");
    return [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta charset="utf-8">',
      '    <meta name="viewport" content="width=device-width, initial-scale=1">',
      `    <title>${escapeHtml(title)}</title>`,
      "  </head>",
      "  <body>",
      "    <main>",
      `      <h1>${escapeHtml(title)}</h1>`,
      `      <p>Findings: ${findings.length}</p>`,
      "      <table><thead><tr>" + head + "</tr></thead><tbody>",
      body,
      "      </tbody></table>",
      "    </main>",
      "  </body>",
      "</html>",
    ].join("\n");
  }

  const escapeCell = (value) =>
    String(value).replaceAll("|", "\\|").replaceAll(/\r?\n/g, "<br>");
  const lines = [
    `# ${title}`,
    "",
    `Findings: ${findings.length}`,
    "",
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(escapeCell).join(" | ")} |`),
  ];
  return lines.join("\n");
}

function renderSarif(findings) {
  const rules = listRules();
  const ruleIndexes = new Map(rules.map((rule, index) => [rule.id, index]));
  const level = (severity) =>
    severity === "error"
      ? "error"
      : severity === "warning"
        ? "warning"
        : "note";
  const projectRoot = pathToFileURL(`${process.cwd()}${path.sep}`).href;
  const results = findings.map((finding) => ({
    ruleId: finding.ruleId,
    ruleIndex: ruleIndexes.get(finding.ruleId),
    level: level(finding.severity),
    message: { text: finding.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: {
            uri: finding.filePath
              .split("/")
              .map((segment) => encodeURIComponent(segment))
              .join("/"),
            uriBaseId: "SRCROOT",
          },
          region: {
            startLine: finding.line,
            startColumn: finding.column,
          },
        },
      },
    ],
  }));

  return JSON.stringify(
    {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [
        {
          tool: {
            driver: {
              name: "Cleanser",
              semanticVersion: VERSION,
              rules: rules.map((rule) => ({
                id: rule.id,
                shortDescription: { text: rule.description },
                defaultConfiguration: { level: level(rule.severity) },
              })),
            },
          },
          originalUriBaseIds: {
            SRCROOT: { uri: projectRoot },
          },
          results,
        },
      ],
    },
    null,
    2,
  );
}

async function loadOptionalConfig() {
  try {
    return await loadConfig();
  } catch (error) {
    if (error.message.startsWith(`Missing ${CONFIG_FILE}`)) return undefined;
    throw error;
  }
}

function renderDependencyGraph(graph, format) {
  if (format === "json") return JSON.stringify(graph, null, 2);

  if (format === "mermaid") {
    const identifiers = new Map(
      graph.nodes.map((node, index) => [node, `file${index}`]),
    );
    const lines = ["graph TD"];
    for (const node of graph.nodes) {
      const label = node.replaceAll('"', "&quot;");
      lines.push(`  ${identifiers.get(node)}["${label}"]`);
    }
    for (const edge of graph.edges) {
      if (edge.targetPath) {
        lines.push(
          `  ${identifiers.get(edge.sourcePath)} --> ${identifiers.get(edge.targetPath)}`,
        );
      }
    }
    return lines.join("\n");
  }

  const children = new Map(graph.nodes.map((node) => [node, new Set()]));
  const incoming = new Set();
  for (const edge of graph.edges) {
    if (!edge.targetPath) continue;
    children.get(edge.sourcePath).add(edge.targetPath);
    incoming.add(edge.targetPath);
  }

  const lines = [];
  const visited = new Set();
  function visit(node, depth, ancestors) {
    const indent = "  ".repeat(depth);
    if (ancestors.has(node)) {
      lines.push(`${indent}${node} (cycle)`);
      return;
    }
    if (visited.has(node)) {
      lines.push(`${indent}${node} (shared)`);
      return;
    }
    lines.push(`${indent}${node}`);
    visited.add(node);
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(node);
    for (const target of [...children.get(node)].sort()) {
      visit(target, depth + 1, nextAncestors);
    }
  }

  const roots = graph.nodes.filter((node) => !incoming.has(node));
  for (const node of [...roots, ...graph.nodes]) {
    if (!visited.has(node)) visit(node, 0, new Set());
  }
  return lines.length > 0
    ? lines.join("\n")
    : "No configured source files found.";
}

function createApprovalFlow() {
  const terminal = Boolean(process.stdin.isTTY);
  const prompt = createInterface({
    input: process.stdin,
    ...(terminal ? { output: process.stdout } : {}),
    terminal,
    crlfDelay: Infinity,
  });
  const answers = terminal ? undefined : prompt[Symbol.asyncIterator]();

  return {
    async approveChange({ filePath, risk, confidence }) {
      const relative = path.relative(process.cwd(), filePath);
      const question = `Approve [${risk}/${confidence}] ${relative}? [y/N] `;
      let answer;
      if (terminal) {
        answer = await prompt.question(question);
      } else {
        process.stdout.write(question);
        const next = await answers.next();
        answer = next.done ? "" : next.value;
        process.stdout.write(`${answer}\n`);
      }
      return /^y(?:es)?$/i.test(answer.trim());
    },
    close() {
      prompt.close();
    },
  };
}

async function init() {
  return withProjectWriteLock(process.cwd(), async () => {
    const target = path.join(process.cwd(), CONFIG_FILE);
    const jsonTarget = path.join(process.cwd(), CONFIG_JSON_FILE);
    try {
      await fs.lstat(jsonTarget);
      throw new Error(
        `${CONFIG_JSON_FILE} already exists. It was not changed and no YAML config was created.`,
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const template = await fs.readFile(
      new URL("../templates/cleanser.clns", import.meta.url),
      "utf8",
    );

    try {
      await fs.writeFile(target, template, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (error.code === "EEXIST") {
        throw new Error(`${CONFIG_FILE} already exists. It was not changed.`);
      }
      throw new Error(`Could not create ${CONFIG_FILE}: ${error.message}`, {
        cause: error,
      });
    }

    console.log(`Created ${CONFIG_FILE}`);
  });
}

async function run() {
  let parsed;
  try {
    parsed = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`Cleanser: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const { command: requestedCommand, help } = parsed;
  const helpCommand =
    requestedCommand === "format" ? "clean" : requestedCommand;
  if (
    help ||
    requestedCommand === "help" ||
    requestedCommand === "--help" ||
    requestedCommand === "-h"
  ) {
    printHelp(help ? helpCommand : undefined);
    return;
  }
  const command = requestedCommand === "format" ? "clean" : requestedCommand;
  if (command === "git" && !parsed.gitAction) {
    printHelp("git");
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(VERSION);
    return;
  }
  if (command === "approve" || command === "decline") {
    const root = process.cwd();
    const result = await setFileApproval(
      root,
      parsed.approvalFile,
      command === "approve" ? "APPROVE" : "DECLINE",
    );
    console.log(`${result.status}  ${result.file}`);
    if (parsed.formatApproved) {
      const config = await loadConfig(root);
      const files = await collectProjectFiles(root, config);
      const changedFiles = files
        .map((file) => path.relative(root, file).split(path.sep).join("/"))
        .filter(
          (file) =>
            approvalStatus(config, file) === "APPROVE" &&
            normalizeApprovalPath(file) === result.file,
        );
      if (changedFiles.length !== 1) {
        throw new Error(
          "Approval was saved, but the file is unavailable or its decision changed. No formatting was performed.",
        );
      }
      const results = await cleanProject({
        root,
        config,
        changedFiles,
        automatic: true,
        refreshConfig: () => loadConfig(root),
      });
      for (const item of results)
        console.log(
          `${item.status}  ${path.relative(root, item.filePath)}${item.reason ? " - " + item.reason : ""}`,
        );
      if (
        results.length !== 1 ||
        results.some((item) => !["cleaned", "unchanged"].includes(item.status))
      ) {
        process.exitCode = 1;
        if (results.length === 0)
          console.error(
            "Approval was saved, but the file is no longer eligible for formatting.",
          );
      }
    }
    return;
  }
  if (command === "status") {
    const entries = await listFileApprovals(process.cwd());
    for (const entry of entries)
      console.log(
        `${entry.status}  ${entry.file}${entry.available ? "" : " (missing or excluded)"}`,
      );
    return;
  }
  if (command === "baseline") {
    const config = await loadConfig();
    const findings = await analyzeProject({ config });
    const count = await createBaseline(process.cwd(), findings);
    console.log(`Recorded ${count} findings in .cleanser-baseline.json.`);
    return;
  }
  if (command === "init") {
    await init();
    return;
  }
  if (command === "config") {
    if (parsed.configShare) {
      const config = await loadConfig(process.cwd(), { allowDisabled: true });
      console.log(
        JSON.stringify(
          {
            cleanser: {
              version: 1,
              analysis: config.analysis,
              formatting: config.formatting,
              overrides: config.overrides,
            },
          },
          null,
          2,
        ),
      );
      return;
    }
    if (parsed.configDiagnose) {
      const { diagnoseConfig } = await import("./config-diagnostics.js");
      const issues = await diagnoseConfig(process.cwd());
      console.log(JSON.stringify(issues, null, 2));
      if (issues.length) process.exitCode = 1;
      return;
    }
    if (parsed.configEdit) {
      const [action, key, value] = parsed.configEdit;
      if (action === "get")
        console.log(JSON.stringify(await getConfigValue(process.cwd(), key)));
      else {
        const result = await setConfigValue(process.cwd(), key, value);
        console.log(`Updated ${result.key} in ${result.file}.`);
      }
      return;
    }
    if (parsed.configSchemaMigration) {
      console.log(JSON.stringify(await migrateConfigVersion()));
      return;
    }
    if (parsed.configMigrationTo) {
      const result = await migrateConfigFormat({
        root: process.cwd(),
        to: parsed.configMigrationTo,
      });
      console.log(`Migrated ${result.from} to ${result.to}.`);
      return;
    }
    const config = await loadConfig();
    console.log(JSON.stringify(config, null, 2));
    return;
  }
  if (command === "doctor") {
    const config = await loadConfig();
    const files = await collectProjectFiles(process.cwd(), config);
    const [majorVersion, minorVersion] = process.versions.node
      .split(".")
      .map(Number);
    if (majorVersion < 20 || (majorVersion === 20 && minorVersion < 11)) {
      console.error(
        `Node.js ${process.versions.node} is unsupported; Cleanser requires Node.js 20.11 or newer.`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`OK    Node.js ${process.versions.node}`);
    console.log(
      `OK    ${await getConfigFile()} is valid (${config.analysis.preset} preset)`,
    );
    console.log(`OK    ${files.length} supported project file(s)`);
    console.log(`OK    ${config.overrides.length} file-specific override(s)`);
    if (config._editorConfigs.length === 0) {
      console.log("INFO  No .editorconfig files found.");
    } else {
      for (const entry of config._editorConfigs) {
        const editorConfigPath = path
          .relative(process.cwd(), path.join(entry.directory, ".editorconfig"))
          .split(path.sep)
          .join("/");
        console.log(`OK    EditorConfig ${editorConfigPath}`);
      }
    }
    return;
  }
  if (command === "extension") {
    const {
      listExtensions,
      inspectExtension,
      scaffoldExtension,
      sealExtension,
    } = await import("./extension-sdk.js");
    const [action, kind, name] = parsed.args;
    const root = process.cwd();
    const result =
      action === "list"
        ? await listExtensions(root)
        : action === "inspect"
          ? await inspectExtension(root, kind)
          : action === "seal"
            ? await sealExtension(root, kind)
            : await scaffoldExtension(root, kind, name);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "editor") {
    const { editorSetup, installEditorSetup } =
      await import("./editor-setup.js");
    console.log(
      parsed.args[0] === "install"
        ? JSON.stringify(
            await installEditorSetup(
              parsed.args[1],
              parsed.args[2].slice("--directory=".length),
            ),
            null,
            2,
          )
        : editorSetup(parsed.args[1]).content,
    );
    return;
  }
  if (command === "workspace") {
    const { inspectWorkspaces } = await import("./workspaces.js");
    const result = await inspectWorkspaces(process.cwd(), parsed.args[0]);
    console.log(JSON.stringify(result, null, 2));
    if (result.some((item) => item.status === "error")) process.exitCode = 1;
    return;
  }
  if (command === "bounded-analysis") {
    const { analyzeBounded } = await import("./bounded-analysis.js");
    const config = await loadConfig();
    const changedFiles = parsed.changedOnly
      ? await listChangedFiles()
      : undefined;
    console.log(
      JSON.stringify(await analyzeBounded({ config, changedFiles }), null, 2),
    );
    return;
  }
  if (command === "packs" || command === "adapter") {
    const { managePacks, previewAdapter, runAdapterProject } =
      await import("./extensions.js");
    const result =
      command === "packs"
        ? await managePacks(parsed.args)
        : parsed.args[0] === "project"
          ? await runAdapterProject(
              process.cwd(),
              parsed.args[1].slice("--trust-adapter=".length),
              { apply: parsed.args.includes("--apply") },
            )
          : await previewAdapter(
              process.cwd(),
              parsed.args[0],
              parsed.args[1].slice("--trust-adapter=".length),
            );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "trends") {
    const { qualityTrends } = await import("./trends.js");
    console.log(
      JSON.stringify(
        await qualityTrends({
          config: await loadConfig(),
          record: parsed.record,
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === "api-docs") {
    const { renderApiReference } = await import("./api-reference.js");
    console.log(await renderApiReference());
    return;
  }
  if (command === "symbols") {
    const { projectSymbols } = await import("./symbols.js");
    console.log(
      JSON.stringify(
        await projectSymbols({ config: await loadConfig() }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === "workspace-clean") {
    const config = await loadOptionalConfig();
    const plan = await planWorkspaceCleanup({ config });
    if (!parsed.workspaceApply) {
      if (parsed.json) console.log(JSON.stringify(plan, null, 2));
      else if (!plan.length)
        console.log("No eligible workspace cleanup candidates.");
      else
        for (const entry of plan)
          console.log(`REVIEW  ${entry.path} (${entry.ruleId})`);
      return;
    }
    let approved = parsed.workspaceApproved;
    if (parsed.workspaceInteractive) {
      const flow = createApprovalFlow();
      approved = [];
      try {
        for (const entry of plan) {
          if (
            await flow.approveChange({
              filePath: path.resolve(entry.path),
              risk: "cleanup",
              confidence: entry.ruleId,
            })
          )
            approved.push(entry.path);
        }
      } finally {
        flow.close();
      }
    }
    if (!approved.length) {
      console.log("No candidates approved. Nothing changed.");
      return;
    }
    const result = await applyWorkspaceCleanup({
      config,
      approved,
      reviewedPlan: plan,
    });
    console.log(
      `Quarantined ${result.removed.length} item(s). Restore with cleanser workspace-restore --run=${result.runId} --apply`,
    );
    return;
  }
  if (command === "workspace-restore") {
    const result = await restoreWorkspaceCleanup({
      runId: parsed.workspaceRun,
    });
    console.log(
      `Restored ${result.restored.length} item(s) from ${result.runId}.`,
    );
    return;
  }
  if (command === "audit") {
    const result = await auditProject({ checkLink: parsed.checkLink });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (parsed.checkLink)
      console.log(
        "Selected HTTPS link: " + result.summary.documentation.remoteLinkStatus,
      );
    for (const item of result.findings) {
      console.log(
        `${item.frameworkId ? `${item.filePath}:${item.line}:${item.column}` : item.filePath} ${item.ruleId} ${item.message}`,
      );
    }
    console.log(
      `\nScanned ${result.summary.fileCount} file(s) in ${result.summary.directoryCount} directory(s); ${result.findings.length} finding(s).`,
    );
    return;
  }
  if (command === "typecheck") {
    const result = await typecheckProject();
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (!result.configured) {
      console.log("No tsconfig.json found; TypeScript checking was skipped.");
    } else if (result.diagnostics.length === 0) {
      console.log(`OK    TypeScript checked ${result.fileCount} file(s).`);
    } else {
      for (const diagnostic of result.diagnostics) {
        const location = diagnostic.filePath
          ? `${diagnostic.filePath}:${diagnostic.line}:${diagnostic.column}`
          : "tsconfig.json";
        console.log(
          `${location} ${diagnostic.category} TS${diagnostic.code} ${diagnostic.message}`,
        );
      }
      console.log(
        `\nFound ${result.diagnostics.length} TypeScript diagnostic(s).`,
      );
    }
    if (
      result.diagnostics.some((diagnostic) => diagnostic.category === "error")
    ) {
      process.exitCode = 1;
    }
    return;
  }
  if (command === "metrics") {
    const config = await loadConfig();
    const changedFiles = parsed.changedOnly
      ? await listChangedFiles({ root: process.cwd() })
      : undefined;
    const result = await reportProjectMetrics({ config, changedFiles });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const file of result.files) {
        if (file.error) {
          console.error(`${file.filePath} ERROR ${file.error}`);
          continue;
        }
        const metrics = file.metrics;
        console.log(
          `${file.filePath} functions=${metrics.functionCount} classes=${metrics.classCount} cyclomatic=${metrics.cyclomaticComplexity} cognitive=${metrics.cognitiveComplexity} dependencies=${metrics.dependencyCount} duplication=${metrics.duplication.percentage.toFixed(2)}% MI=${metrics.maintainabilityIndex.toFixed(2)}`,
        );
        for (const fn of metrics.functions) {
          console.log(
            `  ${fn.startLine} ${fn.name} cyclomatic=${fn.cyclomaticComplexity} cognitive=${fn.cognitiveComplexity} nesting=${fn.maximumNestingDepth} lines=${fn.lineCount} parameters=${fn.parameterCount}`,
          );
        }
      }
      const summary = result.summary;
      console.log(
        `\nScanned ${summary.fileCount} file(s); analyzed ${summary.analyzedFileCount}; ${summary.functionCount} function(s); ${summary.variableCount} variable binding(s); average lexical lifetime ${summary.averageVariableLifetimeLines} line(s); health ${summary.codeHealthScore}; average maintainability ${summary.averageMaintainabilityIndex}; duplication ${summary.duplicationPercentage}%.`,
      );
    }
    if (result.summary.parseErrorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "score") {
    const config = await loadConfig();
    const changedFiles = parsed.changedOnly
      ? await listChangedFiles({ root: process.cwd() })
      : undefined;
    const result = await reportCleanupScore({ config, changedFiles });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Cleanser cleanup score: ${result.summary.score}/100`);
      console.log(
        `Formatting ${result.summary.formattingScore}/100; ${result.summary.filesNeedingFormatting}/${result.summary.filesScanned} file(s) need formatting; ${result.summary.findings} analyzer finding(s) (errors ${result.summary.findingsBySeverity.error}, warnings ${result.summary.findingsBySeverity.warning}, info ${result.summary.findingsBySeverity.info}); ${result.summary.skippedFiles} skipped.`,
      );
    }
    return;
  }
  if (command === "verify") {
    const config = await loadConfig();
    const result = await verifyDeterministicFormatting({
      config,
      compilerOutput: parsed.compilerOutput,
    });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const item of result.files) {
        const diagnostic = item.compilerDiagnostic;
        if (diagnostic) {
          console.log(
            `ERROR  ${item.filePath}:${diagnostic.line}:${diagnostic.column} (${item.compilerPhase}) ${diagnostic.message.replace(/[\x00-\x1f\x7f]/g, " ")}`,
          );
          continue;
        }
        const difference = item.error ?? item.compilerOutputDifference;
        const detail = difference ? `: ${difference}` : "";
        const label =
          item.status === "deterministic"
            ? "OK"
            : item.status === "nondeterministic" ||
                item.status === "compiler-output-mismatch"
              ? "MISMATCH"
              : item.status === "compiler-unavailable"
                ? "UNAVAILABLE"
                : "ERROR";
        console.log(`${label}  ${item.filePath}${detail}`);
      }
      if (
        result.summary.compilerProject &&
        !result.summary.compilerProject.equivalent
      ) {
        for (const difference of result.summary.compilerProject.differences)
          console.log(`Project compiler mismatch: ${difference}`);
      }
      console.log(
        `\nVerified ${result.summary.filesScanned} file(s); ${result.summary.deterministic} deterministic; ${result.summary.nondeterministic} formatting mismatch(es); ${result.summary.errors} error(s)${parsed.compilerOutput ? `; compiler output checked for ${result.summary.compilerFilesScanned} file(s) with ${result.summary.compilerMismatches} mismatch(es), ${result.summary.compilerUnavailable} unavailable` : ""}.`,
      );
    }
    if (
      result.summary.nondeterministic > 0 ||
      result.summary.errors > 0 ||
      (result.summary.compilerMismatches ?? 0) > 0 ||
      (result.summary.compilerUnavailable ?? 0) > 0
    ) {
      process.exitCode = 1;
    }
    return;
  }
  if (command === "regression") {
    const { runRegression } = await import("./regression.js");
    try {
      const result = await runRegression({
        config: await loadConfig(),
        baseline: parsed.baseline,
        create: parsed.create,
      });
      if (parsed.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(
          `Regression ${result.baseline} ${result.status} (${result.files} files)`,
        );
        for (const change of result.differences)
          console.log(`${change.status}  ${change.filePath}`);
      }
      if (!["matched", "created"].includes(result.status)) process.exitCode = 1;
    } catch (error) {
      if (!parsed.json) throw error;
      console.log(JSON.stringify({ status: "error", message: error.message }));
      process.exitCode = 1;
    }
    return;
  }
  if (command === "snapshot") {
    const config = await loadConfig();
    const result = await runFormatSnapshot({
      config,
      update: parsed.updateSnapshot,
    });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.status === "updated") {
      console.log(
        `Updated ${result.snapshotFile} with ${result.summary.files} formatted file(s).`,
      );
    } else if (result.status === "missing") {
      console.error(
        `Missing ${result.snapshotFile}; run "cleanser snapshot --update" to create it.`,
      );
    } else if (result.status === "matched") {
      console.log(
        `Snapshot matched ${result.summary.files} formatted file(s).`,
      );
    } else {
      for (const difference of result.differences) {
        console.log(
          `${difference.status.toUpperCase()}  ${difference.filePath}`,
        );
      }
      console.log(
        `\nSnapshot mismatch: ${result.summary.differences} difference(s). Run "cleanser snapshot --update" to accept the current output.`,
      );
    }
    if (result.status === "missing" || result.status === "mismatch") {
      process.exitCode = 1;
    }
    return;
  }
  if (command === "hooks") {
    const result = await manageGitHook({
      root: process.cwd(),
      action: parsed.hookAction,
      name: parsed.hookName,
    });
    if (result.action === "status") {
      const state = {
        absent: "is not installed",
        managed: "is managed by Cleanser",
        foreign: "exists and is not managed by Cleanser",
      }[result.status];
      console.log(`Git ${result.name} hook ${state}.`);
      return;
    }
    console.log(
      result.status === "installed"
        ? `Installed Cleanser ${result.name} hook.`
        : result.status === "uninstalled"
          ? `Removed Cleanser ${result.name} hook.`
          : `No Cleanser ${result.name} hook was installed.`,
    );
    return;
  }
  if (command === "ci") {
    const result = await createCiConfig({
      root: process.cwd(),
      provider: parsed.ciProvider,
    });
    console.log(`Created ${result.filePath} for ${result.provider}.`);
    return;
  }
  if (command === "eslint") {
    const result = await runEslint({ root: process.cwd() });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const file of result.files) {
        for (const finding of file.messages) {
          console.log(
            `${file.filePath}:${finding.line}:${finding.column} ${finding.severity} ${finding.ruleId} ${finding.message}`,
          );
        }
      }
      console.log(
        `\nESLint scanned ${result.summary.filesScanned} file(s); ${result.summary.errorCount} error(s); ${result.summary.warningCount} warning(s).`,
      );
    }
    if (result.summary.errorCount > 0) process.exitCode = 1;
    return;
  }
  if (command === "lsp") {
    startLanguageServer();
    return;
  }
  if (command === "playground") {
    const playground = await startPlaygroundServer({
      root: process.cwd(),
      port: parsed.playgroundPort ?? 0,
    });
    console.log(
      `Cleanser playground is running at ${playground.url} (loopback only). Press Ctrl+C to stop.`,
    );
    await new Promise((resolve) => playground.server.once("close", resolve));
    return;
  }
  if (command === "rules") {
    const config = await loadOptionalConfig();
    for (const rule of listRules()) {
      const severity =
        config?.analysis.rules[rule.id] ??
        (rule.id === "near-duplicate-code" ? "off" : rule.severity);
      console.log(`${rule.id}\t${severity}\t${rule.description}`);
    }
    return;
  }
  if (command === "explain") {
    if (!parsed.ruleId) {
      printHelp("explain");
      return;
    }
    const rule = listRules().find(
      (candidate) => candidate.id === parsed.ruleId,
    );
    if (!rule) {
      console.error(`Unknown rule: ${parsed.ruleId}. Run "cleanser rules".`);
      process.exitCode = 1;
      return;
    }
    const config = await loadOptionalConfig();
    const severity =
      config?.analysis.rules[rule.id] ??
      (rule.id === "near-duplicate-code" ? "off" : rule.severity);
    console.log(
      `${rule.id} (${severity})\n${rule.description}\n${rule.id === "near-duplicate-code" ? "Disabled by default. Enable with cleanser.analysis.rules.near-duplicate-code: info. Similarity is a heuristic, not proof of equivalent behavior." : "Review the reported location before changing code."}\nConfigure severity under cleanser.analysis.rules.`,
    );
    const examples = ruleExamples(rule.id);
    if (examples)
      console.log(
        `Example to review:\n${examples[0]}\nSuggested approach:\n${examples[1]}`,
      );
    return;
  }
  if (command === "graph") {
    const config = await loadConfig();
    if (parsed.format === "callgraph") {
      const { projectSymbols, renderProjectCallGraph } =
        await import("./symbols.js");
      console.log(renderProjectCallGraph(await projectSymbols({ config })));
    } else if (parsed.format === "cfg") {
      const metrics = await reportProjectMetrics({ config });
      console.log(renderControlFlowGraphs(metrics));
    } else {
      const graph = await buildDependencyGraph({ config });
      console.log(renderDependencyGraph(graph, parsed.format ?? "tree"));
    }
    return;
  }
  if (command === "ast") {
    if (!parsed.filePath) {
      printHelp("ast");
      return;
    }
    const config = await loadConfig();
    const root = process.cwd();
    const absoluteFile = path.resolve(root, parsed.filePath);
    const relativeFile = path.relative(root, absoluteFile);
    if (
      relativeFile === ".." ||
      relativeFile.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativeFile) ||
      !isIncludedPath(relativeFile, config) ||
      !(await isSafeProjectFile(root, absoluteFile))
    ) {
      throw new Error(
        "AST Explorer file must be an included regular project file.",
      );
    }
    const source = await fs.readFile(absoluteFile, "utf8");
    console.log(
      JSON.stringify(inspectSourceAst(source, relativeFile), null, 2),
    );
    return;
  }
  if (command === "refactor") {
    const config = await loadConfig();
    const changedFiles = parsed.changedOnly
      ? await listChangedFiles({ root: process.cwd() })
      : undefined;
    const plan = await previewProjectSafeFixes({
      root: process.cwd(),
      config,
      changedFiles,
    });

    for (const file of plan.files) {
      if (file.fixCount > 0) {
        printStatus(
          "PREVIEW",
          `${file.filePath}: ${file.fixCount} safe fix(es)`,
          "36",
        );
        console.log(file.diff);
      }
      for (const assessment of file.plan.assessments) {
        if (!assessment.fixable) {
          printStatus(
            "REVIEW",
            `${file.filePath}: [${assessment.confidence}] ${assessment.ruleId}: ${assessment.reason}`,
            "33",
          );
        }
      }
      for (const conflict of file.plan.conflicts) {
        printStatus(
          "CONFLICT",
          `${file.filePath}: ${conflict.first.ruleId} overlaps ${conflict.second.ruleId}`,
          "31",
        );
      }
    }

    console.log(
      `\nRefactor preview: ${plan.summary.analyzedFiles} analyzed file(s), ${plan.summary.filesWithFixes} file(s) with fixes, ${plan.summary.fixCount} fix(es), ${plan.summary.conflictCount} conflict(s), ${plan.summary.manualReviewCount} manual-review finding(s).`,
    );
    if (plan.summary.fixCount === 0) {
      console.log("No safe analyzer refactorings are available.");
      return;
    }
    if (!parsed.applyRefactors) {
      console.log(
        'No files were changed. Re-run with "--apply" to review and approve the complete transaction.',
      );
      return;
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error(
        'Applying project refactorings requires an interactive terminal. Run "cleanser refactor" to preview without writing.',
      );
    }

    const approval = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    let answer;
    try {
      answer = await approval.question(
        "Type APPLY to approve every displayed refactoring, or press Enter to cancel: ",
      );
    } finally {
      approval.close();
    }
    if (answer.trim() !== "APPLY") {
      console.log("Refactoring cancelled. No files were changed.");
      return;
    }

    const result = await applyProjectSafeFixes({
      root: process.cwd(),
      config,
      plan,
      confirmed: true,
    });
    console.log(
      `Applied ${result.fixCount} safe fix(es) across ${result.appliedFiles.length} file(s). Original contents are available in .cleanser-backups.`,
    );
    return;
  }

  if (command === "preview") {
    const config = await loadConfig();
    const changedFiles = parsed.changedOnly
      ? await listChangedFiles({ root: process.cwd() })
      : undefined;
    const results = await previewProject({ config, changedFiles });
    let changed = 0;
    let skipped = 0;
    for (const result of results) {
      if (result.status === "changed") {
        changed++;
        printStatus(
          `[${result.risk}/${result.confidence}]`,
          result.filePath,
          "36",
        );
        if (parsed.verbose) printVerboseResult(result);
        console.log(result.diff);
      } else if (result.status === "unsafe") {
        skipped++;
        printStatus(
          "REVIEW",
          `${result.filePath}: AST equivalence failed: ${result.verificationDifference}`,
          "31",
          console.error,
        );
        console.log(result.diff);
      } else if (result.status === "skipped") {
        skipped++;
        printStatus(
          "SKIP",
          `${result.filePath}: ${result.reason.split("\n")[0]}`,
          "33",
          console.error,
        );
      }
    }
    if (changed === 0) console.log("No formatting changes to preview.");
    console.log(
      `\nPreviewed ${results.length} file(s); ${changed} change(s); ${skipped} skipped.`,
    );
    if (skipped > 0) process.exitCode = 1;
    return;
  }
  if (command === "watch") {
    const config = await loadConfig();
    const watcher = startWatcher({
      config,
      checkOnly: parsed.watchCheckOnly,
      onEvent(event) {
        if (parsed.quiet && !["error", "skipped"].includes(event.type)) return;
        if (event.type === "ready") {
          console.log(
            parsed.watchCheckOnly
              ? "Watching configured files; changes will be checked without writing. Press Ctrl+C to stop."
              : "Watching configured files; changes will be formatted safely. Press Ctrl+C to stop.",
          );
        } else if (event.type === "config-reloaded") {
          printStatus(
            "CONFIG",
            `${event.configFile ?? CONFIG_FILE} reloaded`,
            "36",
          );
        } else if (event.filePath) {
          const prefix =
            event.type === "formatted"
              ? "CLEAN"
              : event.type === "needs-formatting"
                ? "NEEDS"
                : event.type === "skipped"
                  ? "SKIP"
                  : "ERROR";
          const colorCode =
            event.type === "formatted"
              ? "32"
              : event.type === "needs-formatting" || event.type === "skipped"
                ? "33"
                : "31";
          printStatus(
            prefix,
            `${event.filePath}${event.message ? `: ${event.message}` : ""}`,
            colorCode,
            event.type === "error" ? console.error : console.log,
          );
        } else if (event.message) {
          console.error(colorize(`Cleanser watch: ${event.message}`, "31"));
        }
      },
    });
    const stop = () => watcher.close();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await watcher.closed;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    return;
  }
  if (command === "git") {
    console.log(
      await inspectGit({
        root: process.cwd(),
        action: parsed.gitAction,
        value: parsed.gitValue,
      }),
    );
    return;
  }
  if (command === "pr-report") {
    const config = await loadConfig();
    const result = await createPullRequestReport({
      root: process.cwd(),
      config,
      base: parsed.pullRequestBase,
    });
    console.log(
      parsed.json ? JSON.stringify(result, null, 2) : result.markdown,
    );
    return;
  }
  if (command === "recover") {
    if (!parsed.recoverMode) {
      console.log(JSON.stringify(await inspectTransaction(), null, 2));
      return;
    }
    const discard = parsed.recoverMode === "discard";
    const result = await recoverTransaction({
      direction: discard ? undefined : parsed.recoverMode,
      discard,
      confirmed: true,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.conflicts?.length > 0) process.exitCode = 1;
    return;
  }
  if (parsed.replay) {
    console.log(
      JSON.stringify(
        await replayRun({
          runId: parsed.replay,
          direction: command,
          confirmed: true,
        }),
        null,
        2,
      ),
    );
    return;
  }
  if (command === "history") {
    if (parsed.verifyRuns) {
      console.log(JSON.stringify(await verifyHistory(), null, 2));
      return;
    }
    if (parsed.historyRuns) {
      const runs = await listCleanupHistory();
      console.log(
        runs.length > 0
          ? runs
              .map(
                (run) =>
                  `${run.id}  ${run.createdAt}  ${run.fileCount} file(s)  ${run.bytes} byte(s)`,
              )
              .join("\n")
          : "No Cleanser cleanup runs are available.",
      );
      return;
    }
    const backups = await listBackups();
    console.log(
      backups.length > 0
        ? backups.join("\n")
        : "No Cleanser backups are available.",
    );
    return;
  }
  if (command === "restore") {
    if (!parsed.restoreConfirmed) {
      throw new Error(
        'Restore replaces a file. Re-run with "--yes" to confirm.',
      );
    }
    const restored = parsed.restoreRunId
      ? await restoreHistorySnapshot({
          filePath: parsed.restoreFile,
          runId: parsed.restoreRunId,
          version: parsed.restoreVersion,
        })
      : await restoreBackup({ filePath: parsed.restoreFile });
    console.log(
      parsed.restoreRunId
        ? `RESTORED  ${restored.filePath} from ${restored.runId} (${restored.version})`
        : `RESTORED  ${restored.filePath}`,
    );
    return;
  }
  if (command === "analyze" || command === "report" || command === "security") {
    const config = await loadConfig();
    const changedFiles = parsed.changedOnly
      ? await listChangedFiles({ root: process.cwd() })
      : undefined;
    const baseline = await readBaseline(process.cwd());
    const includeFinding = baselineFilter(baseline);
    if (parsed.format === "ndjson") {
      const { streamAnalysis } = await import("./analysis-stream.js");
      try {
        const summary = await streamAnalysis({
          config,
          changedFiles,
          plugin: parsed.plugin,
          includeFinding,
        });
        console.error(JSON.stringify({ type: "summary", ...summary }));
        if (summary.warning || summary.error) process.exitCode = 1;
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "error",
            message:
              error.code === "EPIPE"
                ? "Output closed before completion."
                : error.message,
          }),
        );
        process.exitCode = 1;
      }
      return;
    }
    const allFindings = await analyzeProject({
      config,
      changedFiles,
      cache: parsed.cache,
    });
    if (parsed.plugin) {
      const { pluginFindings } = await import("./extensions.js");
      allFindings.push(
        ...(await pluginFindings(
          process.cwd(),
          config,
          parsed.plugin,
          changedFiles,
        )),
      );
      allFindings.sort((a, b) =>
        a.filePath < b.filePath
          ? -1
          : a.filePath > b.filePath
            ? 1
            : a.start - b.start ||
              (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0),
      );
    }
    const newFindings = allFindings.filter(includeFinding);
    const findings =
      command === "security"
        ? newFindings.filter((finding) => SECURITY_RULE.test(finding.ruleId))
        : newFindings;
    const format = parsed.json
      ? "json"
      : (parsed.format ??
        (command === "report" || command === "security" ? "markdown" : "text"));
    if (format === "text") {
      for (const finding of findings) {
        const severity = colorize(
          finding.severity,
          finding.severity === "error"
            ? "31"
            : finding.severity === "warning"
              ? "33"
              : "36",
        );
        console.log(
          `${finding.filePath}:${finding.line}:${finding.column} ${severity} ${finding.ruleId} ${finding.message}`,
        );
      }
      const counts = { error: 0, warning: 0, info: 0 };
      for (const finding of findings) counts[finding.severity]++;
      console.log(
        `\nFound ${findings.length} finding(s). ${counts.error} errors, ${counts.warning} warnings, ${counts.info} info.`,
      );
    } else {
      console.log(
        renderFindings(
          findings,
          format,
          command === "security"
            ? "Cleanser security report"
            : "Cleanser analysis report",
        ),
      );
    }
    if (
      findings.some(
        (finding) =>
          finding.severity === "warning" || finding.severity === "error",
      )
    ) {
      process.exitCode = 1;
    }
    return;
  }
  if (command !== "clean" && command !== "check") {
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  const config = await loadConfig();
  if (parsed.commitCleanup) {
    await assertCleanGitWorkingTree({ root: process.cwd() });
  }
  const changedFiles = parsed.changedOnly
    ? await listChangedFiles({ root: process.cwd() })
    : undefined;
  const approvalFlow = parsed.tui
    ? createTerminalReview()
    : parsed.interactive
      ? createApprovalFlow()
      : undefined;
  let progressDisplayed = false;
  const showProgress = process.stdout.isTTY && !parsed.quiet && !parsed.tui;
  const controller = new AbortController();
  const cancel = () => {
    controller.abort();
    approvalFlow?.close();
  };
  let results;
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    results = await cleanProject({
      config,
      write: command === "clean",
      allowDirty: parsed.allowDirty,
      changedFiles,
      limits: parsed.limits,
      signal: controller.signal,
      approveChange: approvalFlow?.approveChange,
      onProgress: showProgress
        ? ({ completed, total }) => {
            progressDisplayed = true;
            const verb = command === "clean" ? "Formatting" : "Checking";
            process.stdout.write(`\r${verb} ${completed}/${total} file(s)...`);
          }
        : undefined,
    });
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    approvalFlow?.close();
    if (progressDisplayed) process.stdout.write("\r\u001b[2K");
  }
  if (parsed.commitCleanup) {
    const files = results
      .filter((result) => result.status === "cleaned")
      .map((result) =>
        path.relative(process.cwd(), result.filePath).split(path.sep).join("/"),
      );
    if (files.length > 0) {
      const commit = await commitCleanFiles({
        root: process.cwd(),
        files,
        message: parsed.commitMessage ?? "chore: apply Cleanser formatting",
      });
      if (!parsed.quiet) {
        printStatus(
          "COMMIT",
          `${commit.commit}: ${commit.files.length} formatted file(s) committed.`,
          "32",
        );
      }
    } else if (!parsed.quiet) {
      printStatus(
        "OK",
        "No files needed formatting; no commit was created.",
        "32",
      );
    }
  }
  let changed = 0;
  let skipped = 0;

  for (const result of results) {
    const name = path.relative(process.cwd(), result.filePath);
    if (result.status === "skipped") {
      skipped++;
      printStatus(
        "SKIP",
        `${name}: ${result.reason.split("\n")[0]}`,
        "33",
        console.error,
      );
    } else if (result.status === "not-approved") {
      skipped++;
      if (!parsed.quiet)
        printStatus("DECLINED", `${name}: change declined`, "33");
    } else if (result.status === "unchanged") {
      if (!parsed.quiet) printStatus("OK", name, "32");
    } else {
      changed++;
      if (!parsed.quiet) {
        printStatus(
          command === "clean" ? "CLEAN" : "NEEDS",
          name,
          command === "clean" ? "32" : "33",
        );
        if (parsed.verbose) printVerboseResult(result);
      }
    }
  }

  const action = command === "clean" ? "formatted" : "need formatting";
  if (!parsed.quiet) {
    console.log(
      `\nScanned ${results.length} file(s); ${changed} ${action}; ${skipped} skipped.`,
    );
  }
  if (command === "check" && (changed > 0 || skipped > 0)) process.exitCode = 1;
}

if (
  process.argv[1] &&
  (await fs.realpath(process.argv[1]).catch(() => null)) ===
    (await fs.realpath(fileURLToPath(import.meta.url)))
) {
  run().catch((error) => {
    console.error(`Cleanser: ${error.message}`);
    process.exitCode = 1;
  });
}
