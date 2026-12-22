import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isIncludedPath,
  isSafeProjectFile,
  resolveFileConfig,
  formatSource,
  compareAstEquivalence,
} from "./cleaner.js";
import { analyzeProject, createSafeFixPlan } from "./analyzer.js";
import {
  loadConfig,
  CONFIG_FILE,
  CONFIG_JSON_FILE,
  getConfigFile,
} from "./config.js";
import { diagnoseConfig } from "./config-diagnostics.js";
import { allowsAutomaticFormatting } from "./approval-policy.js";
import { explainRule } from "./rule-explanation.js";

const HEADER_END = Buffer.from("\r\n\r\n");
const MAX_HEADER_BYTES = 8 * 1024;
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const ANALYSIS_DELAY_MS = 250;
const SEVERITY = Object.freeze({ error: 1, warning: 2, info: 3 });

function toFilePath(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file:")) return undefined;
  try {
    return path.resolve(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

function isInside(root, filePath) {
  const relative = path.relative(root, filePath);
  return (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}

function applyChanges(text, changes) {
  let result = text;
  for (const change of changes) {
    if (typeof change?.text !== "string") return undefined;
    if (change.range === undefined) {
      result = change.text;
      continue;
    }
    const start = offsetAt(result, change.range.start);
    const end = offsetAt(result, change.range.end);
    if (start === undefined || end === undefined || end < start)
      return undefined;
    result = result.slice(0, start) + change.text + result.slice(end);
  }
  return result;
}

function partialHeaderDelimiterLength(buffer) {
  for (
    let length = Math.min(HEADER_END.length - 1, buffer.length);
    length > 0;
    length--
  ) {
    if (
      buffer
        .subarray(buffer.length - length)
        .equals(HEADER_END.subarray(0, length))
    ) {
      return length;
    }
  }
  return 0;
}

function lineEndPosition(source) {
  const lines = source.split(/\r\n|\r|\n/u);
  return {
    line: lines.length - 1,
    character: lines.at(-1).length,
  };
}

function offsetAt(source, position) {
  if (
    !Number.isSafeInteger(position?.line) ||
    !Number.isSafeInteger(position?.character) ||
    position.line < 0 ||
    position.character < 0
  ) {
    return undefined;
  }
  let line = 0;
  let start = 0;
  while (line < position.line) {
    const match = /\r\n|\r|\n/u.exec(source.slice(start));
    if (!match) return undefined;
    start += match.index + match[0].length;
    line++;
  }
  let end = start;
  while (end < source.length && source[end] !== "\r" && source[end] !== "\n") {
    end++;
  }
  return Math.min(start + position.character, end);
}

function positionAt(source, offset) {
  const prefix = source.slice(0, offset);
  const lines = prefix.split(/\r\n|\r|\n/u);
  return { line: lines.length - 1, character: lines.at(-1).length };
}

function minimalTextEdit(source, formatted) {
  let start = 0;
  const limit = Math.min(source.length, formatted.length);
  while (start < limit && source[start] === formatted[start]) start++;
  while (
    start > 0 &&
    /[\uD800-\uDBFF]/u.test(source[start - 1]) &&
    /[\uDC00-\uDFFF]/u.test(source[start] ?? "")
  ) {
    start--;
  }
  let suffix = 0;
  while (
    suffix < source.length - start &&
    suffix < formatted.length - start &&
    source[source.length - suffix - 1] ===
      formatted[formatted.length - suffix - 1]
  ) {
    suffix++;
  }
  return {
    range: {
      start: positionAt(source, start),
      end: positionAt(source, source.length - suffix),
    },
    newText: formatted.slice(start, formatted.length - suffix),
  };
}

function createMessageParser(onMessage, onError) {
  let buffer = Buffer.alloc(0);
  let failed = false;

  const append = (chunk, start, end) => {
    if (end <= start) return;
    const part = chunk.subarray(start, end);
    buffer = buffer.length === 0 ? part : Buffer.concat([buffer, part]);
  };

  const fail = (message) => {
    failed = true;
    buffer = Buffer.alloc(0);
    onError(message);
  };

  return (chunk) => {
    if (failed) return;
    let offset = 0;

    while (true) {
      let headerEnd = buffer.indexOf(HEADER_END);
      if (headerEnd < 0) {
        if (offset >= chunk.length) return;
        const capacity = MAX_HEADER_BYTES + HEADER_END.length - buffer.length;
        if (capacity <= 0) {
          fail("LSP message header exceeds the 8 KB limit.");
          return;
        }
        const nextOffset = Math.min(chunk.length, offset + capacity);
        append(chunk, offset, nextOffset);
        offset = nextOffset;
        headerEnd = buffer.indexOf(HEADER_END);
        if (headerEnd < 0) {
          const headerBytes =
            buffer.length - partialHeaderDelimiterLength(buffer);
          if (headerBytes > MAX_HEADER_BYTES) {
            fail("LSP message header exceeds the 8 KB limit.");
          }
          return;
        }
      }

      if (headerEnd > MAX_HEADER_BYTES) {
        fail("LSP message header exceeds the 8 KB limit.");
        return;
      }

      const header = buffer.subarray(0, headerEnd).toString("ascii");
      const lengthMatch = header.match(/(?:^|\r\n)content-length:\s*(\d+)/i);
      const messageStart = headerEnd + HEADER_END.length;
      if (!lengthMatch) {
        buffer = buffer.subarray(messageStart);
        if (buffer.length === 0) buffer = Buffer.alloc(0);
        onError("LSP message is missing Content-Length.");
        continue;
      }

      const contentLength = Number(lengthMatch[1]);
      if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
        buffer = buffer.subarray(messageStart);
        onError("LSP Content-Length must be a non-negative safe integer.");
        continue;
      }
      if (contentLength > MAX_MESSAGE_BYTES) {
        fail("LSP message exceeds the 16 MB size limit.");
        return;
      }

      const messageEnd = messageStart + contentLength;
      if (buffer.length < messageEnd) {
        if (offset >= chunk.length) return;
        const nextOffset = Math.min(
          chunk.length,
          offset + messageEnd - buffer.length,
        );
        append(chunk, offset, nextOffset);
        offset = nextOffset;
        if (buffer.length < messageEnd) return;
      }

      const body = buffer.subarray(messageStart, messageEnd).toString("utf8");
      buffer = buffer.subarray(messageEnd);
      if (buffer.length === 0) buffer = Buffer.alloc(0);
      try {
        onMessage(JSON.parse(body));
      } catch (error) {
        onError("Could not parse LSP message: " + error.message);
      }
    }
  };
}

export function startLanguageServer({
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const workspaces = new Map();
  let shutdownRequested = false;
  let messageQueue = Promise.resolve();
  let analysisQueue = Promise.resolve();
  let analysisTimer;
  const documents = new Map();
  const cancelled = new Set();
  const pending = new Set();

  const send = (message) => {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    stdout.write(
      Buffer.concat([
        Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"),
        body,
      ]),
    );
  };
  const logError = (message) => {
    stderr.write(`Cleanser LSP: ${message}\n`);
  };
  const respondError = (id, error, code = -32603) => {
    send({
      jsonrpc: "2.0",
      id,
      error: { code, message: error.message ?? String(error) },
    });
  };
  const publish = (uri, version, diagnostics) => {
    send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri,
        ...(Number.isInteger(version) ? { version } : {}),
        diagnostics,
      },
    });
  };

  function workspaceFor(filePath) {
    return [...workspaces.keys()]
      .filter((root) => isInside(root, filePath))
      .sort((left, right) => right.length - left.length)[0];
  }

  async function addWorkspace(rootPath) {
    const root = path.resolve(rootPath);
    try {
      workspaces.set(root, await loadConfig(root));
    } catch (error) {
      workspaces.set(root, null);
      logError(error.message);
    }
  }

  async function resolveTarget(uri, refresh = false) {
    const filePath = toFilePath(uri);
    const root = filePath && workspaceFor(filePath);
    if (!root) return undefined;
    if (refresh) await addWorkspace(root);
    const config = workspaces.get(root);
    const relative = path.relative(root, filePath).split(path.sep).join("/");
    if (
      !config?.enabled ||
      !isIncludedPath(relative, config) ||
      !(await isSafeProjectFile(root, filePath))
    ) {
      return undefined;
    }
    return { root, config, filePath, relative };
  }

  async function configTarget(uri) {
    const filePath = toFilePath(uri),
      root = filePath && workspaceFor(filePath);
    if (
      !root ||
      path.dirname(filePath) !== root ||
      ![CONFIG_FILE, CONFIG_JSON_FILE].includes(path.basename(filePath))
    )
      return undefined;
    try {
      if ((await getConfigFile(root)) !== path.basename(filePath))
        return undefined;
    } catch {
      return undefined;
    }
    return root;
  }

  async function analyzeOpenDocuments() {
    const snapshot = new Map(documents);
    for (const root of workspaces.keys()) await addWorkspace(root);
    const roots = new Map();
    for (const [uri, document] of snapshot) {
      const configRoot = await configTarget(uri);
      if (configRoot) {
        const issues = await diagnoseConfig(configRoot, document.text);
        if (documents.get(uri) !== document) continue;
        document.configIssues = issues;
        publish(
          uri,
          document.version,
          issues.map((issue) => ({
            range: {
              start: positionAt(document.text, issue.start),
              end: positionAt(document.text, issue.end),
            },
            severity: 1,
            code: issue.code,
            source: "Cleanser",
            message: issue.message,
          })),
        );
        continue;
      }
      const target = await resolveTarget(uri);
      if (!target) {
        if (
          workspaceFor(toFilePath(uri) ?? "/") &&
          documents.get(uri) === document &&
          document.findings
        )
          publish(uri, document.version, []);
        continue;
      }
      if (!roots.has(target.root)) roots.set(target.root, []);
      roots.get(target.root).push({ uri, document, ...target });
    }
    for (const [root, targets] of roots) {
      const findings = await analyzeProject({
        root,
        config: workspaces.get(root),
        sourceOverrides: new Map(
          targets.map(({ filePath, document }) => [
            path.normalize(filePath),
            document.text,
          ]),
        ),
      });
      for (const { uri, document, relative } of targets) {
        if (documents.get(uri) !== document) continue;
        document.findings = findings.filter(
          (finding) => finding.filePath === relative,
        );
        publish(
          uri,
          document.version,
          document.findings.map((finding) => ({
            range: {
              start: positionAt(document.text, finding.start),
              end: positionAt(document.text, finding.end),
            },
            severity: SEVERITY[finding.severity] ?? 3,
            code: finding.ruleId,
            source: "Cleanser",
            message: finding.message,
          })),
        );
      }
    }
  }

  function scheduleAnalysis() {
    clearTimeout(analysisTimer);
    analysisTimer = setTimeout(() => {
      analysisQueue = analysisQueue
        .then(analyzeOpenDocuments)
        .catch((error) => logError(error.message ?? String(error)));
    }, ANALYSIS_DELAY_MS);
  }

  async function codeActions(params) {
    const uri = params?.textDocument?.uri;
    const document = documents.get(uri);
    const configRoot = document && (await configTarget(uri));
    if (configRoot) {
      if (!Number.isInteger(document.version)) return [];
      const start = offsetAt(document.text, params.range?.start),
        end = offsetAt(document.text, params.range?.end);
      if (start === undefined || end === undefined) return [];
      const issues = await diagnoseConfig(configRoot, document.text);
      if (documents.get(uri) !== document) return [];
      return issues
        .filter(
          (issue) => issue.fix && issue.start <= end && issue.end >= start,
        )
        .map(({ fix }) => ({
          title: fix.title,
          kind: "quickfix",
          edit: {
            documentChanges: [
              {
                textDocument: { uri, version: document.version },
                edits: [
                  {
                    range: {
                      start: positionAt(document.text, fix.start),
                      end: positionAt(document.text, fix.end),
                    },
                    newText: fix.newText,
                  },
                ],
              },
            ],
          },
        }));
    }
    const target = document && (await resolveTarget(uri, true));
    if (!target || !document.findings) return [];
    const start = offsetAt(document.text, params.range?.start);
    const end = offsetAt(document.text, params.range?.end);
    if (start === undefined || end === undefined) return [];

    const actions = [];
    for (const finding of document.findings) {
      if (finding.start > end || finding.end < start) continue;
      const explanation = explainRule(
        finding.ruleId,
        target.config,
        target.relative,
      );
      if (explanation) {
        actions.push({
          title: `Explain ${explanation.id}`,
          kind: "quickfix",
          command: {
            title: `Explain ${explanation.id}`,
            command: "cleanser.explainRule",
            arguments: [explanation.id, explanation.severity],
          },
        });
      }
      const plan = createSafeFixPlan(
        document.text,
        target.filePath,
        [finding],
        target.config,
      );
      for (const fix of plan.fixes) {
        actions.push({
          title: fix.title,
          kind: "quickfix",
          edit: {
            documentChanges: [
              {
                textDocument: { uri, version: document.version },
                edits: [
                  {
                    range: {
                      start: positionAt(document.text, fix.start),
                      end: positionAt(document.text, fix.end),
                    },
                    newText: fix.newText,
                  },
                ],
              },
            ],
          },
        });
      }
    }
    return actions;
  }

  async function formatDocument(params, requestedRange) {
    if (workspaces.size === 0)
      throw new Error("Initialize the Cleanser LSP first.");
    const uri = params?.textDocument?.uri;
    const target = await resolveTarget(uri, true);
    if (!target) return [];
    const { root, filePath, relative: normalized, config } = target;
    if (
      !isIncludedPath(normalized, config) ||
      !allowsAutomaticFormatting(config, normalized)
    )
      return [];
    const version = documents.get(uri)?.version;
    const source = documents.has(uri)
      ? documents.get(uri).text
      : await fs.readFile(filePath, "utf8");
    let range;
    if (requestedRange !== undefined) {
      const start = offsetAt(source, requestedRange.start);
      const end = offsetAt(source, requestedRange.end);
      if (start === undefined || end === undefined || end < start) {
        throw new Error("The requested formatting range is invalid.");
      }
      range = { start, end };
    }
    const fileConfig = resolveFileConfig(config, normalized);
    const formatted = await formatSource(source, filePath, fileConfig, range);
    if (formatted === source) return [];
    const verification = await compareAstEquivalence(
      source,
      formatted,
      filePath,
      fileConfig,
    );
    if (!verification.equivalent) {
      logError(
        `Skipped ${normalized}: source-equivalence check failed (${verification.difference}).`,
      );
      return [];
    }
    const latest = await loadConfig(root);
    if (
      !allowsAutomaticFormatting(latest, normalized) ||
      !isIncludedPath(normalized, latest) ||
      JSON.stringify(latest) !== JSON.stringify(config) ||
      JSON.stringify(latest._editorConfigs) !==
        JSON.stringify(config._editorConfigs) ||
      !(await isSafeProjectFile(root, filePath)) ||
      documents.get(uri)?.version !== version ||
      (documents.has(uri)
        ? documents.get(uri).text !== source
        : (await fs.readFile(filePath, "utf8").catch(() => undefined)) !==
          source)
    )
      return [];
    return range
      ? [minimalTextEdit(source, formatted)]
      : [
          {
            range: {
              start: { line: 0, character: 0 },
              end: lineEndPosition(source),
            },
            newText: formatted,
          },
        ];
  }

  async function handle(message) {
    const hasId = Object.hasOwn(message, "id");
    try {
      if (hasId && cancelled.delete(message.id)) {
        respondError(message.id, new Error("Request cancelled."), -32800);
        return;
      }
      if (message.method === "initialize") {
        const { workspaceFolders, rootUri, rootPath } = message.params ?? {};
        const folders = (workspaceFolders ?? [])
          .map((folder) => toFilePath(folder?.uri))
          .filter(Boolean);
        if (folders.length === 0) {
          folders.push(toFilePath(rootUri) ?? rootPath ?? process.cwd());
        }
        for (const folder of folders) await addWorkspace(folder);
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            capabilities: {
              textDocumentSync: { openClose: true, change: 2, save: true },
              codeActionProvider: { codeActionKinds: ["quickfix"] },
              executeCommandProvider: { commands: ["cleanser.explainRule"] },
              documentFormattingProvider: true,
              documentRangeFormattingProvider: true,
              workspace: {
                workspaceFolders: {
                  supported: true,
                  changeNotifications: true,
                },
              },
            },
            serverInfo: { name: "Cleanser", version: "0.1.0" },
          },
        });
        return;
      }
      if (message.method === "initialized") return;
      if (message.method === "shutdown") {
        shutdownRequested = true;
        clearTimeout(analysisTimer);
        if (hasId) send({ jsonrpc: "2.0", id: message.id, result: null });
        return;
      }
      if (message.method === "exit") {
        process.exitCode = shutdownRequested ? 0 : 1;
        stdin.pause?.();
        return;
      }
      if (message.method === "textDocument/didOpen") {
        const document = message.params?.textDocument;
        if (
          typeof document?.uri === "string" &&
          typeof document.text === "string"
        ) {
          documents.set(document.uri, {
            text: document.text,
            version: document.version,
          });
          scheduleAnalysis();
        }
        return;
      }
      if (message.method === "textDocument/didChange") {
        const { uri, version } = message.params?.textDocument ?? {};
        const changes = message.params?.contentChanges;
        const current = documents.get(uri);
        if (!current || !Array.isArray(changes)) return;
        if (Number.isInteger(version) && version <= current.version) return;
        const text = applyChanges(current.text, changes);
        if (text === undefined) {
          documents.delete(uri);
          publish(uri, version, []);
          logError(
            "Lost synchronization with " + uri + "; reopen the document.",
          );
          return;
        }
        documents.set(uri, { text, version });
        scheduleAnalysis();
        return;
      }
      if (message.method === "textDocument/didSave") {
        scheduleAnalysis();
        return;
      }
      if (message.method === "textDocument/didClose") {
        const uri = message.params?.textDocument?.uri;
        if (documents.delete(uri)) publish(uri, undefined, []);
        return;
      }
      if (message.method === "workspace/didChangeWorkspaceFolders") {
        const { added = [], removed = [] } = message.params?.event ?? {};
        for (const folder of removed)
          workspaces.delete(toFilePath(folder?.uri));
        for (const folder of added) {
          const folderPath = toFilePath(folder?.uri);
          if (folderPath) await addWorkspace(folderPath);
        }
        scheduleAnalysis();
        return;
      }
      if (message.method === "workspace/didChangeConfiguration") {
        for (const root of workspaces.keys()) await addWorkspace(root);
        scheduleAnalysis();
        return;
      }
      if (message.method === "textDocument/codeAction") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: await codeActions(message.params),
        });
        return;
      }
      if (message.method === "workspace/executeCommand") {
        const [ruleId, severity] = message.params?.arguments ?? [];
        const rule =
          message.params?.command === "cleanser.explainRule"
            ? explainRule(ruleId)
            : undefined;
        if (!rule) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32602,
              message: "Unknown Cleanser command or rule.",
            },
          });
          return;
        }
        const level = ["error", "warning", "info", "off"].includes(severity)
          ? severity
          : rule.severity;
        send({
          jsonrpc: "2.0",
          method: "window/showMessage",
          params: {
            type: 3,
            message: `${rule.id} (${level}): ${rule.description}`,
          },
        });
        send({ jsonrpc: "2.0", id: message.id, result: null });
        return;
      }
      if (message.method === "textDocument/formatting") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: await formatDocument(message.params),
        });
        return;
      }
      if (message.method === "textDocument/rangeFormatting") {
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: await formatDocument(message.params, message.params?.range),
        });
        return;
      }
      if (hasId) {
        send({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: -32601,
            message: `Method not found: ${message.method}`,
          },
        });
      }
    } catch (error) {
      if (hasId) respondError(message.id, error);
      else logError(error.message ?? String(error));
    }
  }

  const parseChunk = createMessageParser((message) => {
    if (message.method === "$/cancelRequest") {
      if (pending.has(message.params?.id)) cancelled.add(message.params.id);
      return;
    }
    const tracked = Object.hasOwn(message, "id");
    if (tracked) pending.add(message.id);
    messageQueue = messageQueue
      .then(() => handle(message))
      .catch((error) => logError(error.message ?? String(error)))
      .finally(() => {
        if (!tracked) return;
        pending.delete(message.id);
        cancelled.delete(message.id);
      });
  }, logError);
  stdin.on("data", parseChunk);
  stdin.on("error", (error) => logError(error.message));
  return {
    stop: () => {
      clearTimeout(analysisTimer);
      stdin.off("data", parseChunk);
    },
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  startLanguageServer();
}
