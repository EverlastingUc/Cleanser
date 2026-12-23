import { systemsInspection } from "./systems.js";
import { reviewPrimitiveLiteral, reviewDynamicCall } from "./literal-review.js";
import { inspectLanguageDocumentation } from "./language-documentation.js";
import { createRequire } from "node:module";
import path from "node:path";

export const grammars = Object.freeze({
  ".py": "python",
  ".c": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".rs": "rust",
  ".cs": "c_sharp",
  ".go": "go",
  ".rb": "ruby",
  ".swift": "swift",
  ".kt": "kotlin",
  ".dart": "dart",
  ".lua": "lua",
  ".java": "java",
  ".php": "php",
});
export const cleanupExtensions = Object.keys(grammars).filter(
  (ext) => ![".java", ".php"].includes(ext),
);
const require = createRequire(import.meta.url);
const languages = new Map();
// Grammar linking mutates one shared WebAssembly runtime. Concurrent cold
// loads can bind a scanner from a different grammar on Node 20. Serialize
// only linking, and share a pending request between files of the same kind.
let grammarQueue = Promise.resolve();
let runtime;
async function parserFor(name) {
  runtime ??= import("cleanser-parser").then(async (mod) => {
    await mod.Parser.init();
    return mod;
  });
  const { Parser, Language } = await runtime;
  if (!languages.has(name)) {
    const pkg = ["kotlin", "toml", "bash"].includes(name)
      ? "tree-sitter-wasms"
      : "@repomix/tree-sitter-wasms";
    const location = require.resolve(
      pkg + "/out/tree-sitter-" + name + ".wasm",
    );
    const loading = grammarQueue.then(() => Language.load(location));
    languages.set(name, loading);
    grammarQueue = loading.then(
      () => undefined,
      () => {
        languages.delete(name);
      },
    );
  }
  const language = await languages.get(name);
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

const declarations = new Set([
  "function_definition",
  "function_item",
  "function_declaration",
  "function_signature",
  "method",
  "method_declaration",
  "function_definition_statement",
  "class_declaration",
  "class_definition",
  "struct_item",
  "class",
  "interface_declaration",
  "enum_declaration",
  "struct_specifier",
]);
function declarationName(node) {
  let name = node.childForFieldName("name");
  if (!name && node.type === "function_definition") {
    name = node.childForFieldName("declarator");
    while (name?.childForFieldName("declarator"))
      name = name.childForFieldName("declarator");
  }
  if (!name && node.type === "function_declaration")
    name = node.namedChildren.find((n) => n.type === "simple_identifier");
  return name;
}
function literalCondition(node, language) {
  let condition = node.childForFieldName("condition");
  if (!condition && ["kotlin", "dart"].includes(language))
    condition = node.firstNamedChild;
  while (
    condition &&
    ["parenthesized_expression", "condition_clause", "condition"].includes(
      condition.type,
    ) &&
    condition.namedChildCount === 1
  )
    condition = condition.firstNamedChild;
  if (!condition) return;
  if (
    ["true", "false", "boolean_literal", "boolean"].includes(condition.type) ||
    (["c", "cpp"].includes(language) &&
      condition.type === "number_literal" &&
      /^[01]$/.test(condition.text))
  )
    return condition;
}
function position(node) {
  return {
    start: node.startIndex,
    end: node.endIndex,
    line: node.startPosition.row + 1,
    column: node.startPosition.column + 1,
  };
}
// Use a cursor to avoid recursion on deeply nested user input.
function inspect(tree, cleanup, filePath, language, layout) {
  const systems = systemsInspection(language, filePath, layout);
  const root = tree.rootNode;
  const findings = [],
    symbols = [],
    tokens = [],
    protectedLines = new Set();
  const cursor = tree.walk();
  try {
    do {
      const node = cursor.currentNode;
      if (node.isError || node.isMissing) {
        findings.push({
          filePath,
          ruleId: "syntax-error",
          severity: "error",
          message: "Invalid or incomplete " + language + " syntax.",
          ...position(node),
        });
        break;
      }
      if (!root.hasError) {
        systems?.inspect(node, findings, protectedLines);
        const literalIssue = reviewPrimitiveLiteral(node, language, filePath);
        if (literalIssue) findings.push(literalIssue);
        const dynamicIssue = reviewDynamicCall(node, language, filePath);
        if (dynamicIssue) findings.push(dynamicIssue);
        const documentation = inspectLanguageDocumentation(
          node,
          language,
          filePath,
        );
        if (documentation) findings.push(documentation);
        if (declarations.has(node.type)) {
          const name = declarationName(node);
          if (name)
            symbols.push({
              name: name.text,
              kind: node.type,
              ...position(name),
            });
        }
        if (
          [
            "if_statement",
            "if_expression",
            "if",
            "while_statement",
            "while",
          ].includes(node.type)
        ) {
          const condition = literalCondition(node, language);
          if (condition)
            findings.push({
              filePath,
              ruleId: "constant-condition",
              severity: "info",
              message:
                "A literal condition fixes the branch outcome. Review whether this is intentional.",
              ...position(condition),
            });
        }
        if (cleanup && layout && systems && node.childCount > 0) {
          tokens.push([node.type, node.childCount]);
        }
        if (cleanup && node.childCount === 0) {
          tokens.push([
            node.type,
            node.startPosition.row,
            layout && systems ? null : node.startPosition.column,
            node.text,
          ]);
        }
        if (
          cleanup &&
          /string|comment|heredoc|regex|preproc|interpolation|raw_text|macro|data_section/.test(
            node.type,
          )
        ) {
          for (
            let line = node.startPosition.row;
            line <= node.endPosition.row;
            line++
          )
            protectedLines.add(line);
        }
      }
      if (cursor.gotoFirstChild()) continue;
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent())
          return { findings, symbols, tokens, protectedLines, systems };
      }
    } while (true);
  } finally {
    cursor.delete();
  }
  return { findings, symbols: [], tokens: [], protectedLines };
}

export async function inspectLanguage(source, filePath, options = {}) {
  const language = grammars[path.extname(filePath).toLowerCase()];
  if (!language) throw new Error("Unsupported grammar: " + filePath);
  if (Buffer.byteLength(source) > 2 * 1024 * 1024) {
    const message = "Language parser limit exceeded (2 MiB).";
    if (options.cleanup) throw new Error(message);
    return {
      filePath,
      language,
      symbols: [],
      findings: [
        {
          filePath,
          ruleId: "analysis-limit",
          message,
          severity: "warning",
          start: 0,
          end: 0,
          line: 1,
          column: 1,
        },
      ],
    };
  }
  if (language === "lua") return inspectLua(source, filePath, options);
  const parser = await parserFor(language);
  function read(text) {
    const tree = parser.parse(text);
    if (!tree) throw new Error("Language parsing failed.");
    try {
      return inspect(
        tree,
        options.cleanup,
        filePath,
        language,
        options.indentation,
      );
    } finally {
      tree.delete();
    }
  }
  try {
    const before = read(source);
    const result = {
      language,
      filePath,
      findings: before.findings,
      symbols: before.symbols,
    };
    if (!options.cleanup) return result;
    if (before.findings.some((f) => f.severity === "error"))
      throw new Error("Cannot format invalid " + language + " syntax.");
    if (
      /\r(?!\n)/.test(source) ||
      (language === "ruby" && /^__END__\r?$/m.test(source))
    )
      return { ...result, formatted: source };
    // Preserve line boundaries and protected literal/comment contents.
    let line = 0;
    let formatted = source.replace(/[^\r\n]*(?:\r\n|\n|\r|$)/g, (part) => {
      if (
        before.protectedLines.has(line++) ||
        /(?:\\|\?\?\/)[ \t]+(?:\r?\n|\r)?$/.test(part)
      )
        return part;
      const end = part.match(/(?:\r\n|\r|\n)$/)?.[0] ?? "";
      const lineText = part.slice(0, part.length - end.length);
      let n = lineText.length;
      while (n && [" ", "\t"].includes(lineText[n - 1])) n--;
      return lineText.slice(0, n) + end;
    });
    if (before.systems && options.indentation)
      formatted = before.systems.format(
        formatted,
        before.protectedLines,
        options.indentation,
      );
    if (source !== formatted) {
      const after = read(formatted);
      if (
        after.findings.some((f) => f.severity === "error") ||
        JSON.stringify(before.tokens) !== JSON.stringify(after.tokens)
      )
        throw new Error("Cleanup changed parsed tokens or positions.");
    }
    return { ...result, formatted };
  } finally {
    parser.delete();
  }
}

function inspectLua(source, filePath, options) {
  const lua = require("luaparse");
  const result = { filePath, language: "lua", symbols: [], findings: [] };
  const ranges = [];
  const spacing = [];
  function parse(text, collect) {
    return lua.parse(text, {
      luaVersion: "5.3",
      locations: collect,
      ranges: collect,
      comments: true,
      onCreateNode(node) {
        if (!collect) return;
        const pos = (n) => ({
          start: n.range[0],
          end: n.range[1],
          line: n.loc.start.line,
          column: n.loc.start.column + 1,
        });
        if (node.type === "FunctionDeclaration" && node.identifier) {
          const id = node.identifier;
          result.symbols.push({
            name: text.slice(...id.range),
            kind: node.type,
            ...pos(id),
          });
        }
        if (
          node.type === "CallExpression" &&
          node.base?.type === "Identifier" &&
          ["load", "loadstring"].includes(node.base.name)
        ) {
          result.findings.push({
            filePath,
            ruleId: "dynamic-code-review",
            severity: "warning",
            message:
              "Review dynamic Lua code loading and the origin of its input.",
            ...pos(node.base),
          });
        }
        if (node.condition?.type === "BooleanLiteral")
          result.findings.push({
            filePath,
            ruleId: "constant-condition",
            severity: "info",
            message: "Literal boolean condition.",
            ...pos(node.condition),
          });
        if (["StringLiteral", "Comment"].includes(node.type))
          ranges.push(node.range);
        if (
          options.cleanup &&
          ["BinaryExpression", "LogicalExpression"].includes(node.type)
        ) {
          const left = node.left?.range,
            right = node.right?.range;
          if (left && right) {
            const gap = text.slice(left[1], right[0]);
            if (gap.trim() === node.operator && !/[\r\n]/.test(gap))
              spacing.push([left[1], right[0], " " + node.operator + " "]);
          }
        }
      },
    });
  }
  try {
    const tree = parse(source, true);
    const sourceLines = source.split(/\r?\n/);
    for (const node of tree.body) {
      if (
        node.type !== "FunctionDeclaration" ||
        node.isLocal ||
        node.identifier?.type !== "Identifier"
      )
        continue;
      const name = node.identifier;
      const previousLine = sourceLines[node.loc.start.line - 2] ?? "";
      if (/^\s*---\s*\S/u.test(previousLine)) continue;
      result.findings.push({
        filePath,
        ruleId: "missing-function-documentation",
        severity: "info",
        message:
          "Public declaration has no documentation comment: " + name.name + ".",
        start: name.range[0],
        end: name.range[1],
        line: name.loc.start.line,
        column: name.loc.start.column + 1,
      });
    }
  } catch (error) {
    if (options.cleanup || !(error instanceof SyntaxError)) throw error;
    return {
      ...result,
      symbols: [],
      findings: [
        {
          filePath,
          ruleId: "syntax-error",
          severity: "error",
          message: "Invalid Lua syntax.",
          line: error.line ?? 1,
          column: (error.column ?? 0) + 1,
          start: error.index ?? 0,
          end: error.index ?? 0,
        },
      ],
    };
  }
  if (options.cleanup) {
    let i = 0;
    ranges.sort((a, b) => a[0] - b[0]);
    let formatted = source.replace(/[^\r\n]+/g, (line, start) => {
      const trimmed = line.trimEnd();
      if (!/^[ \t]*$/.test(line.slice(trimmed.length))) return line;
      const offset = start + trimmed.length;
      while (i < ranges.length && ranges[i][1] <= offset) i++;
      return i < ranges.length && ranges[i][0] < start + line.length
        ? line
        : trimmed;
    });
    // Apply offsets before trimming, since trimming can change later offsets.
    let spaced = source;
    for (const [start, end, replacement] of spacing.sort(
      (a, b) => b[0] - a[0],
    )) {
      if (ranges.some(([a, b]) => a < end && b > start)) continue;
      spaced = spaced.slice(0, start) + replacement + spaced.slice(end);
    }
    if (spaced !== source) {
      const verified = inspectLua(spaced, filePath, {
        cleanup: true,
        spacingPass: true,
      });
      formatted = verified.formatted;
    }
    if (
      formatted !== source &&
      JSON.stringify(parse(source, false)) !==
        JSON.stringify(parse(formatted, false))
    )
      throw new Error("Lua syntax tree changed.");
    result.formatted = formatted;
  }
  return result;
}

// Inspect a parsed source tree synchronously without retaining WASM nodes.
// The callback is skipped for invalid syntax, unsupported grammars or oversized input.
export async function withLanguageSyntaxTree(
  source,
  filePath,
  inspectTree,
  languageOverride,
) {
  const ext = path.extname(filePath).toLowerCase();
  const language =
    languageOverride ?? (ext === ".toml" ? "toml" : grammars[ext]);
  if (
    !language ||
    language === "lua" ||
    Buffer.byteLength(source) > 2 * 1024 * 1024
  )
    return undefined;
  const parser = await parserFor(language);
  try {
    const tree = parser.parse(source);
    if (!tree) return undefined;
    try {
      if (tree.rootNode.hasError) return undefined;
      return inspectTree(tree.rootNode);
    } finally {
      tree.delete();
    }
  } finally {
    parser.delete();
  }
}
