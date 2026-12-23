import { componentExtensions, inspectComponent } from "./component-analysis.js";
import { scriptExtensions, inspectScript } from "./script-analysis.js";
import { validateJSDoc } from "./jsdoc-validation.js";
import { publicDocumentationTargets } from "./public-documentation.js";
import {
  analysisCacheKey,
  readAnalysisCache,
  writeAnalysisCache,
} from "./persistent-analysis-cache.js";
import { isProviderToken } from "./secret-patterns.js";
import { ignoredLines } from "./ignore.js";
import { allowsRuleFix } from "./approval-policy.js";
import { parseSyntax } from "./ast-cache.js";
import { inspectData } from "./data-analysis.js";
import { grammars, inspectLanguage } from "./polyglot.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import ts from "typescript";
import {
  collectProjectFiles,
  isSafeProjectFile,
  resolveFileConfig,
} from "./cleaner.js";
import { buildDependencyGraph } from "./dependency-graph.js";
import { buildControlFlowGraph } from "./control-flow.js";
import { readCachedText } from "./file-cache.js";
import { createScanBudget } from "./scan-budget.js";

const BUILTIN_MODULES = new Set(
  builtinModules.flatMap((name) => [name, name.replace(/^node:/, "")]),
);

const RULES = Object.freeze([
  {
    id: "sql-unbounded-write",
    severity: "warning",
    description: "Review SQL updates or deletes without a WHERE clause.",
  },
  {
    id: "sql-wildcard",
    severity: "info",
    description:
      "Review SQL wildcard projections when a stable column contract is required.",
  },
  {
    id: "dynamic-code-review",
    severity: "warning",
    description: "Review dynamic shell or PowerShell code execution.",
  },
  {
    id: "incompatible-literal",
    severity: "warning",
    description:
      "A literal appears incompatible with its declared primitive type.",
  },
  {
    id: "toml-duplicate-key",
    severity: "error",
    description: "A TOML key is defined more than once.",
  },
  {
    id: "near-duplicate-code",
    severity: "info",
    description:
      "Function bodies share most of their statements. This heuristic is opt-in.",
  },
  {
    id: "analysis-limit",
    description: "A configured analysis exceeds a resource limit.",
    severity: "warning",
  },
  {
    id: "component-compiler",
    severity: "warning",
    description:
      "A Svelte or Astro compiler or frontmatter parser reports a problem.",
  },
  {
    id: "component-raw-html",
    severity: "warning",
    description: "Raw HTML insertion requires trusted or sanitized input.",
  },
  {
    id: "component-hydration",
    severity: "warning",
    description: "An Astro hydration directive needs review.",
  },
  {
    id: "syntax-error",
    severity: "error",
    description: "Source code could not be parsed.",
  },
  {
    id: "unused-variable",
    severity: "warning",
    description: "A local variable is declared but never read.",
  },
  {
    id: "unused-constant",
    severity: "warning",
    description: "A local constant is declared but never read.",
  },
  {
    id: "unused-function",
    severity: "warning",
    description: "A local function is declared but never used.",
  },
  {
    id: "unused-class",
    severity: "warning",
    description: "A local class is declared but never used.",
  },
  {
    id: "unused-type",
    severity: "warning",
    description: "A local type declaration is declared but never used.",
  },
  {
    id: "unused-import",
    severity: "warning",
    description: "An imported binding is never used.",
  },
  {
    id: "unused-parameter",
    severity: "warning",
    description: "A function parameter is never read.",
  },
  {
    id: "duplicate-declaration",
    severity: "error",
    description: "A name is declared more than once in the same scope.",
  },
  {
    id: "duplicate-import",
    severity: "warning",
    description: "A module is imported more than once in the same file.",
  },
  {
    id: "import-order",
    severity: "info",
    description: "Consecutive type-only imports are not in lexical order.",
  },
  {
    id: "import-grouping",
    severity: "info",
    description:
      "Imports from different module groups are not visually separated.",
  },
  {
    id: "import-path-normalization",
    severity: "info",
    description: "A relative import path contains redundant dot segments.",
  },
  {
    id: "relative-import-consistency",
    severity: "info",
    description: "Relative imports mix extensionful and extensionless paths.",
  },
  {
    id: "redundant-array-operation",
    severity: "info",
    description: "An array map callback returns its input unchanged.",
  },
  {
    id: "unreachable-code",
    severity: "warning",
    description: "The compiler can prove this statement cannot run.",
  },
  {
    id: "unused-label",
    severity: "warning",
    description: "A label is declared but no break or continue uses it.",
  },
  {
    id: "empty-function",
    severity: "info",
    description: "A function body contains no statements.",
  },
  {
    id: "empty-block",
    severity: "info",
    description: "A block contains no statements.",
  },
  {
    id: "empty-catch",
    severity: "warning",
    description: "A catch block discards the caught error.",
  },
  {
    id: "constant-condition",
    severity: "warning",
    description: "A conditional expression always has the same result.",
  },
  {
    id: "unnecessary-else",
    severity: "info",
    description:
      "The preceding branch always exits, so this else is redundant.",
  },
  {
    id: "redundant-expression",
    severity: "warning",
    description: "This expression statement has no observable effect.",
  },
  {
    id: "redundant-return",
    severity: "info",
    description: "A final bare return can be omitted.",
  },
  {
    id: "prefer-const",
    severity: "info",
    description: "This binding is not reassigned after initialization.",
  },
  {
    id: "prefer-let",
    severity: "info",
    description: "This var binding is a candidate for block-scoped migration.",
  },
  {
    id: "repeated-branch-condition",
    severity: "warning",
    description:
      "An else-if branch repeats an earlier stable condition in the same chain.",
  },
  {
    id: "unnecessary-return-await",
    severity: "info",
    description:
      "This async function returns an awaited value without a nearby catch or finally that needs the await.",
  },
  {
    id: "unnecessary-type-assertion",
    severity: "info",
    description:
      "This TypeScript assertion does not change the compiler-reported type.",
  },
  {
    id: "redundant-type-annotation",
    severity: "info",
    description:
      "A type annotation matches an independently inferred type; review whether the explicit contract is intentional.",
  },
  {
    id: "redundant-parentheses",
    severity: "info",
    description:
      "Parentheses around a simple atomic expression do not change its precedence.",
  },
  {
    id: "simplify-math-expression",
    severity: "info",
    description: "A literal-only numeric expression can be evaluated directly.",
  },
  {
    id: "constant-expression",
    severity: "info",
    description:
      "This expression contains only literals and can be evaluated without runtime values.",
  },
  {
    id: "redundant-ternary",
    severity: "info",
    description: "This ternary has boolean branches that can be simplified.",
  },
  {
    id: "redundant-boolean-expression",
    severity: "info",
    description:
      "A boolean operation can be simplified without changing evaluation.",
  },
  {
    id: "prefer-template-literal",
    severity: "info",
    description:
      "A primitive string concatenation can be expressed with a template literal.",
  },
  {
    id: "prefer-optional-chain",
    severity: "info",
    description:
      "A nullish guard around a property access can use optional chaining.",
  },
  {
    id: "prefer-nullish-coalescing",
    severity: "info",
    description: "A nullish fallback can use the nullish coalescing operator.",
  },
  {
    id: "object-shorthand",
    severity: "info",
    description:
      "Use object property shorthand when a key and local binding have the same name.",
  },
  {
    id: "empty-spread",
    severity: "info",
    description:
      "A spread has a statically empty set of literal entries; iterator behavior may require review.",
  },
  {
    id: "hardcoded-api-key",
    severity: "warning",
    description:
      "A credential-like value is assigned to an API key or secret setting.",
  },
  {
    id: "hardcoded-password",
    severity: "warning",
    description: "A non-placeholder password is embedded in source code.",
  },
  {
    id: "private-key",
    severity: "error",
    description: "A private-key block is embedded in source code.",
  },
  {
    id: "suspicious-url",
    severity: "warning",
    description: "A URL uses an executable scheme or embeds credentials.",
  },
  {
    id: "unsafe-eval",
    severity: "warning",
    description: "Direct eval executes a string as source code.",
  },
  {
    id: "unsafe-dynamic-code",
    severity: "warning",
    description: "The Function constructor compiles a string as source code.",
  },
  {
    id: "dangerous-shell-command",
    severity: "warning",
    description:
      "A shell command is built from dynamic input or enables a shell for a process.",
  },
  {
    id: "insecure-http",
    severity: "warning",
    description: "A remote URL uses unencrypted HTTP.",
  },
  {
    id: "weak-cryptography",
    severity: "warning",
    description: "MD5 or SHA-1 is selected for a cryptographic hash.",
  },
  {
    id: "insecure-random",
    severity: "warning",
    description: "Math.random is not suitable for security-sensitive values.",
  },
  {
    id: "regex-dos-risk",
    severity: "warning",
    description:
      "A regular expression contains nested or overlapping repetition that may cause excessive backtracking.",
  },
  {
    id: "sql-injection-risk",
    severity: "warning",
    description: "A dynamic value is interpolated into a SQL query string.",
  },
  {
    id: "xss-risk",
    severity: "warning",
    description: "HTML is assigned through an injection-prone DOM property.",
  },
  {
    id: "path-traversal-risk",
    severity: "warning",
    description:
      "A path is joined with a value named like user-controlled input.",
  },
  {
    id: "unsafe-deserialization",
    severity: "warning",
    description:
      "A general-purpose deserializer or virtual machine evaluates data.",
  },
  {
    id: "insecure-file-permissions",
    severity: "warning",
    description: "A filesystem operation grants permissions to every user.",
  },
  {
    id: "high-cyclomatic-complexity",
    severity: "warning",
    description: "A function has more than 10 independent control-flow paths.",
  },
  {
    id: "high-cognitive-complexity",
    severity: "warning",
    description: "A function exceeds the cognitive complexity threshold of 15.",
  },
  {
    id: "long-function",
    severity: "warning",
    description: "A function spans more than 50 source lines.",
  },
  {
    id: "deep-nesting",
    severity: "warning",
    description: "A function nests control flow deeper than four levels.",
  },
  {
    id: "too-many-parameters",
    severity: "warning",
    description: "A function declares more than five parameters.",
  },
  {
    id: "large-class",
    severity: "warning",
    description: "A class spans more than 100 source lines.",
  },
  {
    id: "too-many-dependencies",
    severity: "warning",
    description: "A file imports or requires more than 20 modules.",
  },
  {
    id: "high-file-complexity",
    severity: "warning",
    description: "A file's combined cyclomatic complexity exceeds 100.",
  },
  {
    id: "duplicate-code",
    severity: "warning",
    description:
      "A substantial function body duplicates another body after local binding names are normalized.",
  },
  {
    id: "broken-import",
    severity: "warning",
    description:
      "A relative import does not resolve to a supported project file.",
  },
  {
    id: "circular-dependency",
    severity: "warning",
    description:
      "Project modules in this component depend on one another cyclically.",
  },
  {
    id: "outdated-todo",
    severity: "info",
    description: "A TODO comment has an explicit due date that has passed.",
  },
  {
    id: "fixme-comment",
    severity: "warning",
    description: "A FIXME comment marks an unresolved code issue.",
  },
  {
    id: "duplicate-comment",
    severity: "info",
    description:
      "The same substantive comment appears more than once in a file.",
  },
  {
    id: "empty-comment",
    severity: "info",
    description: "A comment contains no text.",
  },
  {
    id: "commented-out-code",
    severity: "info",
    description: "A comment appears to contain disabled source code.",
  },
  {
    id: "missing-function-documentation",
    severity: "info",
    description: "An exported function or class has no JSDoc description.",
  },
  {
    id: "missing-public-documentation",
    severity: "info",
    description:
      "An exported type, enum, or variable has no JSDoc description.",
  },
  {
    id: "missing-parameter-documentation",
    severity: "info",
    description: "A documented function has parameters missing @param tags.",
  },
  {
    id: "missing-return-documentation",
    severity: "info",
    description:
      "A documented function returns a value but has no @returns tag.",
  },
  {
    id: "invalid-jsdoc",
    severity: "warning",
    description:
      "JSDoc contains a syntax error, duplicate parameter tag, or unmatched parameter name.",
  },
]);
const REDUNDANT_PRIMITIVE_TYPES = new Set([
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.StringKeyword,
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.BigIntKeyword,
]);

const RULE_BY_ID = new Map(RULES.map((rule) => [rule.id, rule]));
const DIAGNOSTIC_RULES = new Map([
  [2300, "duplicate-declaration"],
  [2451, "duplicate-declaration"],
  [7027, "unreachable-code"],
  [7028, "unused-label"],
]);
const ANALYZABLE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

function hasRedundantAtomicParentheses(node) {
  if (!ts.isParenthesizedExpression(node)) return false;
  const expression = node.expression;
  if (ts.isStringLiteral(expression) && ts.isExpressionStatement(node.parent)) {
    return false;
  }
  return (
    ts.isIdentifier(expression) ||
    ts.isNumericLiteral(expression) ||
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    ts.isBigIntLiteral(expression) ||
    ts.isRegularExpressionLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword
  );
}

// Compare parsed structure after removing one pair. Preserve optional-chain
// boundaries and directive prologues, which can change runtime behavior.
function removableGroupedParentheses(node, sourceFile) {
  if (!ts.isParenthesizedExpression(node) || sourceFile.text.length > 8192)
    return false;
  if (hasCommentTrivia(sourceFile, node.getStart(sourceFile), node.end))
    return false;
  let inner = node.expression;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  if (ts.isStringLiteral(inner) && ts.isExpressionStatement(node.parent))
    return false;
  const start = node.getStart(sourceFile);
  const replacement = " " + node.expression.getText(sourceFile) + " ";
  const text =
    sourceFile.text.slice(0, start) +
    replacement +
    sourceFile.text.slice(node.end);
  const parsed = parseSyntax(
    sourceFile.fileName,
    text,
    scriptKind(sourceFile.fileName),
  );
  if (parsed.parseDiagnostics.length) return false;
  function same(a, b) {
    while (ts.isParenthesizedExpression(a)) a = a.expression;
    while (ts.isParenthesizedExpression(b)) b = b.expression;
    if (
      a.kind !== b.kind ||
      (a.flags & ts.NodeFlags.OptionalChain) !==
        (b.flags & ts.NodeFlags.OptionalChain)
    )
      return false;
    const ac = [],
      bc = [];
    ts.forEachChild(a, (child) => {
      ac.push(child);
    });
    ts.forEachChild(b, (child) => {
      bc.push(child);
    });
    if (ac.length !== bc.length) return false;
    if (!ac.length) return a.getText(sourceFile) === b.getText(parsed);
    return ac.every((child, i) => same(child, bc[i]));
  }
  return same(sourceFile, parsed);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function importGroup(specifier) {
  if (isRelativeSpecifier(specifier)) return "relative";
  if (
    specifier.startsWith("#") ||
    specifier.startsWith("@/") ||
    specifier.startsWith("~/")
  ) {
    return "project-alias";
  }
  return BUILTIN_MODULES.has(specifier.replace(/^node:/, ""))
    ? "builtin"
    : "package";
}

function isRelativeSpecifier(specifier) {
  return /^(?:\.\.?)(?:\/|$)/u.test(specifier);
}

function importSeparatorHasBlankLine(separator) {
  return /\n[\t ]*\n/u.test(separator.replace(/\r\n|[\r\u2028\u2029]/gu, "\n"));
}

function unwrapParentheses(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

function shorthandIdentifier(node) {
  if (!ts.isPropertyAssignment(node)) return undefined;
  const value = unwrapParentheses(node.initializer);
  const key = ts.isComputedPropertyName(node.name)
    ? unwrapParentheses(node.name.expression)
    : node.name;
  return ts.isIdentifier(value) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(key)) &&
    key.text === value.text &&
    key.text !== "__proto__"
    ? value
    : undefined;
}

function emptySpreadKind(node, depth = 0) {
  if (depth > 32 || (!ts.isSpreadAssignment(node) && !ts.isSpreadElement(node)))
    return undefined;
  const value = unwrapParentheses(node.expression);
  if (ts.isSpreadElement(node)) {
    return (ts.isArrayLiteralExpression(value) &&
      value.elements.length === 0) ||
      (ts.isStringLiteralLike(value) && value.text === "")
      ? "iterator"
      : undefined;
  }
  // CopyDataProperties ignores nullish values and copies only own enumerable
  // keys. These literal values have none, even with modified prototypes.
  return (ts.isObjectLiteralExpression(value) &&
    value.properties.every(
      (property) => emptySpreadKind(property, depth + 1) === "object",
    )) ||
    (ts.isArrayLiteralExpression(value) && value.elements.length === 0) ||
    (ts.isStringLiteralLike(value) && value.text === "") ||
    ts.isNumericLiteral(value) ||
    ts.isBigIntLiteral(value) ||
    [
      ts.SyntaxKind.NullKeyword,
      ts.SyntaxKind.TrueKeyword,
      ts.SyntaxKind.FalseKeyword,
    ].includes(value.kind) ||
    (ts.isVoidExpression(value) && isPureLiteralExpression(value.expression))
    ? "object"
    : undefined;
}

function emptyObjectSpreadFix(node, sourceFile) {
  if (
    emptySpreadKind(node) !== "object" ||
    !ts.isObjectLiteralExpression(node.parent)
  )
    return undefined;
  const properties = node.parent.properties;
  const source = sourceFile.text;
  const clean = (property) =>
    emptySpreadKind(property) === "object" &&
    !/\/\/|\/\*/u.test(source.slice(property.getFullStart(), property.end));
  if (!clean(node)) return undefined;
  let first = properties.indexOf(node);
  let last = first;
  const gapIsComma = (left, right) =>
    /^\s*,\s*$/u.test(source.slice(left.end, right.getStart(sourceFile)));
  while (
    first > 0 &&
    clean(properties[first - 1]) &&
    gapIsComma(properties[first - 1], properties[first])
  )
    first--;
  while (
    last + 1 < properties.length &&
    clean(properties[last + 1]) &&
    gapIsComma(properties[last], properties[last + 1])
  )
    last++;
  let start = properties[first].getStart(sourceFile);
  let end = properties[last].end;
  if (last + 1 < properties.length) {
    if (!gapIsComma(properties[last], properties[last + 1])) return undefined;
    end = properties[last + 1].getStart(sourceFile);
  } else {
    const tail = source.slice(end, node.parent.end - 1);
    if (!/^\s*,?\s*$/u.test(tail)) return undefined;
    end = node.parent.end - 1;
    if (first > 0) {
      if (!gapIsComma(properties[first - 1], properties[first]))
        return undefined;
      start = properties[first - 1].end;
    }
  }
  return { start, end, newText: "", title: "Remove empty object spread" };
}

const BOOLEAN_COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);

function booleanLiteral(node) {
  node = unwrapParentheses(node);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

// Syntax, not an assertion or a potentially inaccurate TypeScript annotation,
// must guarantee the runtime boolean result before removing coercion.
function isBooleanExpression(node) {
  node = unwrapParentheses(node);
  if (
    booleanLiteral(node) !== undefined ||
    (ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken)
  )
    return true;
  if (ts.isBinaryExpression(node)) {
    return (
      BOOLEAN_COMPARISONS.has(node.operatorToken.kind) ||
      ([
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
      ].includes(node.operatorToken.kind) &&
        isBooleanExpression(node.left) &&
        isBooleanExpression(node.right))
    );
  }
  return (
    ts.isConditionalExpression(node) &&
    isBooleanExpression(node.whenTrue) &&
    isBooleanExpression(node.whenFalse)
  );
}

function booleanSimplification(node, sourceFile, ruleId) {
  const text = (expression) => expression.getText(sourceFile);
  const grouped = (expression) => "(" + text(expression) + ")";
  if (ruleId === "redundant-ternary" && ts.isConditionalExpression(node)) {
    const yes = booleanLiteral(node.whenTrue);
    const no = booleanLiteral(node.whenFalse);
    if (yes === undefined || no === undefined) return undefined;
    if (yes === no) {
      if (isPureLiteralExpression(node.condition)) return "(" + yes + ")";
      // void preserves evaluation but avoids TypeScript's unused-comma warning.
      return "(void " + grouped(node.condition) + ", " + yes + ")";
    }
    return yes ? "!!" + grouped(node.condition) : "!" + grouped(node.condition);
  }
  if (ruleId !== "redundant-boolean-expression") return undefined;
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.ExclamationToken
  ) {
    const operand = unwrapParentheses(node.operand);
    const literal = booleanLiteral(operand);
    if (literal !== undefined) return "(" + !literal + ")";
    if (
      ts.isPrefixUnaryExpression(operand) &&
      operand.operator === ts.SyntaxKind.ExclamationToken &&
      isBooleanExpression(operand.operand)
    )
      return grouped(operand.operand);
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    for (const [literalNode, other] of [
      [node.left, node.right],
      [node.right, node.left],
    ]) {
      const literal = booleanLiteral(literalNode);
      if (literal === undefined || !isBooleanExpression(other)) continue;
      if (
        operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
      ) {
        return literal === (operator === ts.SyntaxKind.EqualsEqualsEqualsToken)
          ? grouped(other)
          : "!" + grouped(other);
      }
      // Identity operations preserve both the returned boolean and evaluation.
      if (
        (operator === ts.SyntaxKind.AmpersandAmpersandToken && literal) ||
        (operator === ts.SyntaxKind.BarBarToken && !literal)
      )
        return grouped(other);
    }
  }
  return undefined;
}

function isTypeOnlyImportDeclaration(node) {
  if (!ts.isImportDeclaration(node) || !node.importClause) return false;
  // Inline type specifiers can still emit an empty runtime import under
  // verbatimModuleSyntax. Only an import type declaration is erased reliably.
  return node.importClause.isTypeOnly;
}

function scriptKind(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function getSmallestNodeAt(sourceFile, position) {
  let current = sourceFile;
  for (;;) {
    const child = current
      .getChildren(sourceFile)
      .find(
        (candidate) =>
          candidate.getStart(sourceFile) <= position &&
          position < candidate.getEnd(),
      );
    if (!child) return current;
    current = child;
  }
}

function createFinding(sourceFile, root, ruleId, node, message, severity) {
  const rule = RULE_BY_ID.get(ruleId);
  const start = Math.max(0, node?.getStart(sourceFile) ?? 0);
  const end = Math.max(start, node?.getEnd() ?? start);
  const location = sourceFile.getLineAndCharacterOfPosition(start);

  return {
    filePath: path
      .relative(root, sourceFile.fileName)
      .split(path.sep)
      .join("/"),
    ruleId,
    severity: severity ?? rule.severity,
    message: message ?? rule.description,
    line: location.line + 1,
    column: location.character + 1,
    start,
    end,
  };
}

function hasCommentTrivia(sourceFile, start, end) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    sourceFile.languageVariant,
    sourceFile.text.slice(start, end),
  );
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
    if (
      scanner.getToken() === ts.SyntaxKind.SingleLineCommentTrivia ||
      scanner.getToken() === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      return true;
    }
  }
  return false;
}

function typedTemplateReplacement(source, filePath, start, end) {
  const options = {
    noLib: true,
    noResolve: true,
    strict: true,
    target: ts.ScriptTarget.Latest,
    jsx: ts.JsxEmit.Preserve,
  };
  const host = ts.createCompilerHost(options);
  const absolute = path.resolve(filePath);
  const tree = ts.createSourceFile(
    absolute,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(filePath),
  );
  if (tree.parseDiagnostics.length) return undefined;
  host.getSourceFile = (name) =>
    path.resolve(name) === absolute ? tree : undefined;
  const program = ts.createProgram([absolute], options, host);
  const checker = program.getTypeChecker();
  let candidate;
  function visit(node) {
    if (
      node.getStart(tree) === start &&
      node.end === end &&
      ts.isBinaryExpression(node)
    )
      candidate = node;
    if (node.pos <= start && node.end >= end) ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!candidate || hasCommentTrivia(tree, start, end)) return undefined;
  if (
    program.getSyntacticDiagnostics(tree).length ||
    program
      .getSemanticDiagnostics(tree)
      .some(
        (diagnostic) =>
          diagnostic.category === ts.DiagnosticCategory.Error &&
          diagnostic.start !== undefined &&
          diagnostic.start < end &&
          diagnostic.start + (diagnostic.length ?? 1) > start,
      )
  )
    return undefined;
  const primitive =
    ts.TypeFlags.StringLike |
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.BigIntLike |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined;
  const typeOf = (node) => checker.getTypeAtLocation(node);
  const isPrimitive = (node) => {
    const type = typeOf(node);
    return (type.isUnion() ? type.types : [type]).every(
      (part) =>
        !(
          part.flags &
          (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)
        ) && Boolean(part.flags & primitive),
    );
  };
  const operands = [];
  function collect(node) {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      typeOf(node).flags & ts.TypeFlags.StringLike
    ) {
      collect(node.left);
      collect(node.right);
    } else {
      operands.push(node);
    }
  }
  if (
    candidate.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
    !(typeOf(candidate).flags & ts.TypeFlags.StringLike)
  )
    return undefined;
  collect(candidate);
  if (!operands.every(isPrimitive)) return undefined;
  let result = "`";
  for (const operand of operands) {
    result += ts.isStringLiteralLike(operand)
      ? escapeTemplateText(operand.text)
      : "${" + operand.getText(tree) + "}";
  }
  return result + "`";
}

function isUnshadowedUndefined(node, sourceFile) {
  if (!ts.isIdentifier(node) || node.text !== "undefined") return false;
  let safe = true;
  function visit(current) {
    if (!safe) return;
    if (
      (ts.isIdentifier(current) &&
        current.text === "undefined" &&
        current !== node) ||
      ts.isWithStatement(current) ||
      (ts.isIdentifier(current) && current.text === "eval")
    ) {
      safe = false;
      return;
    }
    ts.forEachChild(current, visit);
  }
  visit(sourceFile);
  return safe;
}

function flattenLiteralConcatenation(node, operands) {
  if (ts.isParenthesizedExpression(node)) {
    const value = evaluateConstant(node.expression);
    if (
      value === undefined ||
      (value !== null &&
        !["string", "number", "boolean", "bigint"].includes(typeof value))
    ) {
      return false;
    }
    operands.push(node);
    return true;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    // Numeric additions before the first string must remain a single
    // expression. Flattening 1 + 2 + "x" into ${1}${2}x changes its value.
    if (ts.isBinaryExpression(node.left)) {
      const leftValue = evaluateConstant(node.left);
      if (leftValue === undefined) return false;
      if (
        leftValue === null ||
        ["number", "boolean", "bigint"].includes(typeof leftValue)
      ) {
        operands.push(node.left);
        return flattenLiteralConcatenation(node.right, operands);
      }
    }
    return (
      flattenLiteralConcatenation(node.left, operands) &&
      flattenLiteralConcatenation(node.right, operands)
    );
  }
  if (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    operands.push(node);
    return true;
  }
  return false;
}

function escapeTemplateText(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("`", "\\`")
    .replaceAll("${", "\\${")
    .replaceAll("\r", "\\r")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function getSafeQuickFix(source, filePath, ruleId, start, end) {
  if (
    typeof source !== "string" ||
    typeof filePath !== "string" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > source.length
  ) {
    return undefined;
  }
  const sourceFile = parseSyntax(filePath, source, scriptKind(filePath));
  if (sourceFile.parseDiagnostics.length > 0) return undefined;
  let candidate;
  function visit(node) {
    if (
      node.getStart(sourceFile) <= start &&
      node.getEnd() >= end &&
      (!candidate || node.getWidth(sourceFile) < candidate.getWidth(sourceFile))
    ) {
      candidate = node;
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  if (!candidate) return undefined;

  if (
    ruleId === "import-path-normalization" &&
    ts.isStringLiteralLike(candidate) &&
    (((ts.isImportDeclaration(candidate.parent) ||
      ts.isExportDeclaration(candidate.parent)) &&
      candidate.parent.moduleSpecifier === candidate &&
      !candidate.parent.attributes) ||
      (ts.isCallExpression(candidate.parent) &&
        candidate.parent.expression.kind === ts.SyntaxKind.ImportKeyword &&
        candidate.parent.arguments[0] === candidate &&
        candidate.parent.arguments.length === 1) ||
      (ts.isLiteralTypeNode(candidate.parent) &&
        ts.isImportTypeNode(candidate.parent.parent)))
  ) {
    const original = candidate.text;
    const raw = source.slice(candidate.getStart(sourceFile), candidate.end);
    // Preserve URL suffixes, encodings, repeated separators, escapes and
    // trailing separators: loaders can assign them different identities.
    if (
      isRelativeSpecifier(original) &&
      /\/(?:\.|\.\.)\//u.test(original) &&
      !/[\\%?#]/u.test(original) &&
      !original.includes("//") &&
      !original.endsWith("/") &&
      (raw === '"' + original + '"' || raw === "'" + original + "'")
    ) {
      let normalized = path.posix.normalize(original);
      if (!normalized.startsWith("../")) normalized = "./" + normalized;
      if (normalized === original) return undefined;
      try {
        const absolute = path.resolve(filePath);
        const stat = fs.lstatSync(absolute);
        if (
          !stat.isFile() ||
          stat.size > 2 * 1024 * 1024 ||
          fs.readFileSync(absolute, "utf8") !== source
        )
          return undefined;
        const directory = path.dirname(absolute);
        // Native realpath observes actual directory traversal, including
        // symlinks before ..; lexical resolution alone cannot verify this.
        const originalTarget = fs.realpathSync.native(
          directory + path.sep + original,
        );
        const normalizedTarget = fs.realpathSync.native(
          directory + path.sep + normalized,
        );
        if (
          originalTarget !== normalizedTarget ||
          !fs.statSync(originalTarget).isFile()
        )
          return undefined;
        return {
          start: candidate.getStart(sourceFile),
          end: candidate.end,
          newText: raw[0] + normalized + raw[0],
          title: "Normalize verified import path",
        };
      } catch {
        // Missing files, virtual documents and unresolved extensions stay review-only.
      }
    }
  }

  if (
    (ruleId === "prefer-nullish-coalescing" ||
      ruleId === "prefer-optional-chain") &&
    ts.isConditionalExpression(candidate) &&
    !hasCommentTrivia(sourceFile, candidate.getStart(sourceFile), candidate.end)
  ) {
    const checker = conditionChecker(sourceFile, filePath);
    const comparison = nullishComparison(candidate.condition, checker);
    let condition = candidate.condition;
    while (ts.isParenthesizedExpression(condition))
      condition = condition.expression;
    // Loose equality is handled below for compatibility with existing fixes.
    if (
      comparison &&
      ts.isBinaryExpression(condition) &&
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(condition.operatorToken.kind)
    ) {
      const retained = comparison.checksForNullish
        ? candidate.whenFalse
        : candidate.whenTrue;
      const fallback = comparison.checksForNullish
        ? candidate.whenTrue
        : candidate.whenFalse;
      const unwrap = (node) => {
        while (ts.isParenthesizedExpression(node)) node = node.expression;
        return node;
      };
      const value = unwrap(retained);
      const receiver =
        ts.isPropertyAccessExpression(value) ||
        ts.isElementAccessExpression(value)
          ? unwrap(value.expression)
          : undefined;
      let replacement;
      if (
        ruleId === "prefer-nullish-coalescing" &&
        stableLocalSymbol(value, checker) === comparison.symbol
      ) {
        const rhs = fallback.getText(sourceFile);
        replacement = `${value.getText(sourceFile)} ?? (${rhs})`;
      } else if (
        ruleId === "prefer-optional-chain" &&
        receiver &&
        stableLocalSymbol(receiver, checker) === comparison.symbol &&
        !value.questionDotToken &&
        ((ts.isVoidExpression(fallback) &&
          ts.isNumericLiteral(fallback.expression) &&
          fallback.expression.text === "0") ||
          isUnshadowedUndefined(fallback, sourceFile))
      ) {
        const suffix = ts.isPropertyAccessExpression(value)
          ? `?.${value.name.getText(sourceFile)}`
          : `?.[${value.argumentExpression.getText(sourceFile)}]`;
        replacement = receiver.getText(sourceFile) + suffix;
      }
      if (replacement) {
        return {
          start: candidate.getStart(sourceFile),
          end: candidate.end,
          newText: `(${replacement})`,
          title:
            ruleId === "prefer-nullish-coalescing"
              ? "Use nullish coalescing"
              : "Use optional chaining",
        };
      }
    }
  }

  if (
    (ruleId === "prefer-nullish-coalescing" ||
      ruleId === "prefer-optional-chain") &&
    ts.isConditionalExpression(candidate) &&
    !hasCommentTrivia(sourceFile, candidate.getStart(sourceFile), candidate.end)
  ) {
    let condition = candidate.condition;
    while (ts.isParenthesizedExpression(condition)) {
      condition = condition.expression;
    }
    if (ts.isBinaryExpression(condition)) {
      const operator = condition.operatorToken.kind;
      const isNullishCheck =
        operator === ts.SyntaxKind.EqualsEqualsToken ||
        operator === ts.SyntaxKind.ExclamationEqualsToken;
      const identifier =
        ts.isIdentifier(condition.left) &&
        condition.right.kind === ts.SyntaxKind.NullKeyword
          ? condition.left
          : ts.isIdentifier(condition.right) &&
              condition.left.kind === ts.SyntaxKind.NullKeyword
            ? condition.right
            : undefined;
      if (isNullishCheck && identifier) {
        const checksForNullish = operator === ts.SyntaxKind.EqualsEqualsToken;
        const retained = checksForNullish
          ? candidate.whenFalse
          : candidate.whenTrue;
        const fallback = checksForNullish
          ? candidate.whenTrue
          : candidate.whenFalse;
        if (
          ruleId === "prefer-nullish-coalescing" &&
          ts.isIdentifier(retained) &&
          retained.text === identifier.text
        ) {
          const fallbackText = fallback.getText(sourceFile);
          // Mixing ?? with || or && requires parentheses. Conditional,
          // assignment and comma expressions also need grouping here.
          const groupedFallback =
            ts.isBinaryExpression(fallback) ||
            ts.isConditionalExpression(fallback) ||
            ts.isArrowFunction(fallback) ||
            ts.isYieldExpression(fallback)
              ? `(${fallbackText})`
              : fallbackText;
          const replacement = `${identifier.getText(sourceFile)} ?? ${groupedFallback}`;
          return {
            start: candidate.getStart(sourceFile),
            end: candidate.end,
            newText:
              ts.isBinaryExpression(candidate.parent) ||
              ts.isPrefixUnaryExpression(candidate.parent) ||
              ts.isPropertyAccessExpression(candidate.parent) ||
              ts.isElementAccessExpression(candidate.parent) ||
              ts.isCallExpression(candidate.parent)
                ? `(${replacement})`
                : replacement,
            title: "Use nullish coalescing",
          };
        }
        const isVoidZero =
          ts.isVoidExpression(fallback) &&
          ts.isNumericLiteral(fallback.expression) &&
          Number(fallback.expression.text) === 0;
        if (
          ruleId === "prefer-optional-chain" &&
          (isVoidZero || isUnshadowedUndefined(fallback, sourceFile)) &&
          ((ts.isPropertyAccessExpression(retained) &&
            ts.isIdentifier(retained.expression) &&
            retained.expression.text === identifier.text &&
            !retained.questionDotToken) ||
            (ts.isElementAccessExpression(retained) &&
              ts.isIdentifier(retained.expression) &&
              retained.expression.text === identifier.text &&
              !retained.questionDotToken))
        ) {
          const access = ts.isPropertyAccessExpression(retained)
            ? `?.${retained.name.getText(sourceFile)}`
            : `?.[${retained.argumentExpression.getText(sourceFile)}]`;
          return {
            start: candidate.getStart(sourceFile),
            end: candidate.end,
            newText: `${identifier.getText(sourceFile)}${access}`,
            title: "Use optional chaining",
          };
        }
      }
    }
  }

  if (ruleId === "object-shorthand") {
    const value = shorthandIdentifier(candidate);
    if (value && !/\/\/|\/\*/u.test(candidate.getText(sourceFile))) {
      return {
        start: candidate.getStart(sourceFile),
        end: candidate.end,
        newText: value.getText(sourceFile),
        title: "Use object property shorthand",
      };
    }
  }

  if (
    ruleId === "simplify-math-expression" &&
    candidate.getStart(sourceFile) === start &&
    candidate.end === end &&
    !hasCommentTrivia(sourceFile, start, end)
  ) {
    // Enum initializers require TypeScript constant expressions.
    for (let parent = candidate.parent; parent; parent = parent.parent) {
      if (ts.isEnumMember(parent)) return undefined;
      if (ts.isSourceFile(parent)) break;
    }
    const value = numericMathValue(candidate);
    if (value !== undefined && /\.(?:[cm]?ts|tsx)$/iu.test(filePath)) {
      const literal = Object.is(value, -0) ? "-0" : String(value);
      return {
        start,
        end,
        newText: `(${literal} as number)`,
        title: "Evaluate numeric expression",
      };
    }
  }

  if (
    ruleId === "redundant-parentheses" &&
    (hasRedundantAtomicParentheses(candidate) ||
      removableGroupedParentheses(candidate, sourceFile) ||
      (ts.isParenthesizedExpression(candidate) &&
        ts.isObjectLiteralExpression(candidate.expression) &&
        ts.isVariableDeclaration(candidate.parent) &&
        candidate.parent.initializer === candidate)) &&
    !hasCommentTrivia(sourceFile, candidate.getStart(sourceFile), candidate.end)
  ) {
    return {
      start: candidate.getStart(sourceFile),
      end: candidate.getEnd(),
      newText: (() => {
        const inner = candidate.expression.getText(sourceFile);
        if (!hasRedundantAtomicParentheses(candidate)) return " " + inner + " ";
        const before =
          sourceFile.text[candidate.getStart(sourceFile) - 1] ?? "";
        const after = sourceFile.text[candidate.end] ?? "";
        const word = /[\p{ID_Continue}$]/u;
        return (
          (word.test(before) && word.test(inner[0]) ? " " : "") +
          inner +
          ((word.test(inner.at(-1)) && word.test(after)) ||
          (ts.isNumericLiteral(candidate.expression) && after === ".")
            ? " "
            : "")
        );
      })(),
      title: "Remove redundant parentheses",
    };
  }

  if (
    ruleId === "redundant-expression" &&
    ts.isExpressionStatement(candidate.parent) &&
    candidate.parent.expression === candidate &&
    candidate.getStart(sourceFile) === start &&
    candidate.end === end &&
    isRedundantExpressionStatement(candidate.parent)
  ) {
    return redundantStatementFix(candidate.parent, sourceFile);
  }

  if (
    ruleId === "redundant-return" &&
    ts.isReturnStatement(candidate) &&
    candidate.getStart(sourceFile) === start &&
    candidate.end === end &&
    isFinalBareReturn(candidate)
  ) {
    return redundantStatementFix(candidate, sourceFile);
  }

  if (
    ruleId === "redundant-boolean-expression" &&
    ts.isBinaryExpression(candidate) &&
    candidate.getStart(sourceFile) === start &&
    candidate.end === end &&
    !hasCommentTrivia(sourceFile, start, end) &&
    repeatedLogicalOperand(candidate, conditionChecker(sourceFile, filePath))
  ) {
    return {
      start,
      end,
      newText: `(${candidate.left.getText(sourceFile)})`,
      title: "Simplify repeated logical operand",
    };
  }

  if (
    ruleId === "redundant-ternary" ||
    ruleId === "redundant-boolean-expression"
  ) {
    const replacement = booleanSimplification(candidate, sourceFile, ruleId);
    if (
      replacement !== undefined &&
      candidate.getStart(sourceFile) === start &&
      candidate.end === end &&
      !/\/\/|\/\*/u.test(candidate.getText(sourceFile))
    ) {
      return {
        start,
        end,
        newText: replacement,
        title:
          ruleId === "redundant-ternary"
            ? "Simplify boolean conditional"
            : "Simplify boolean expression",
      };
    }
  }

  if (ruleId === "repeated-branch-condition" && ts.isExpression(candidate)) {
    const branch = candidate.parent;
    if (ts.isIfStatement(branch) && branch.expression === candidate) {
      const previous = branch.parent;
      const checker = conditionChecker(sourceFile, filePath);
      if (
        ts.isIfStatement(previous) &&
        previous.elseStatement === branch &&
        sameStableCondition(branch.expression, previous.expression, checker) &&
        !containsHoistedDeclaration(branch.thenStatement) &&
        !hasCommentTrivia(sourceFile, previous.thenStatement.end, branch.end)
      ) {
        return {
          start: previous.thenStatement.end,
          end: branch.end,
          newText: branch.elseStatement
            ? ` else ${branch.elseStatement.getText(sourceFile)}`
            : "",
          title: "Remove repeated else-if branch",
        };
      }
      const block = branch.parent;
      const outer = block.parent;
      if (
        ts.isBlock(block) &&
        block.statements[0] === branch &&
        ts.isIfStatement(outer) &&
        outer.thenStatement === block &&
        (!branch.elseStatement ||
          !containsHoistedDeclaration(branch.elseStatement)) &&
        sameStableCondition(branch.expression, outer.expression, checker) &&
        !hasCommentTrivia(sourceFile, branch.getStart(sourceFile), branch.end)
      ) {
        return {
          start: branch.getStart(sourceFile),
          end: branch.end,
          newText: ts.isBlock(branch.thenStatement)
            ? branch.thenStatement.getText(sourceFile)
            : `{ ${branch.thenStatement.getText(sourceFile)} }`,
          title: "Remove repeated nested condition",
        };
      }
    }
  }

  if (ruleId === "import-order") {
    const statements = sourceFile.statements;
    const importStatement = statements.find(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        statement.getStart(sourceFile) <= start &&
        statement.end >= end,
    );
    const candidateIndex = statements.indexOf(importStatement);
    if (candidateIndex >= 0 && isTypeOnlyImportDeclaration(importStatement)) {
      let first = candidateIndex;
      let last = candidateIndex;
      while (first > 0 && isTypeOnlyImportDeclaration(statements[first - 1])) {
        first--;
      }
      while (
        last + 1 < statements.length &&
        isTypeOnlyImportDeclaration(statements[last + 1])
      ) {
        last++;
      }
      if (last > first) {
        const run = statements.slice(first, last + 1);
        let safe = true;
        let newline;
        for (const statement of run) {
          if (
            hasCommentTrivia(
              sourceFile,
              statement.getStart(sourceFile),
              statement.end,
            )
          ) {
            safe = false;
            break;
          }
        }
        for (let index = first; safe && index < last; index++) {
          const separator = source.slice(
            statements[index].end,
            statements[index + 1].getStart(sourceFile),
          );
          if (!/^(?:\r\n|\r|\n)$/u.test(separator)) {
            safe = false;
          } else {
            newline ??= separator;
            if (separator !== newline) safe = false;
          }
        }
        const ordered = [...run].sort((left, right) =>
          compareText(left.moduleSpecifier.text, right.moduleSpecifier.text),
        );
        if (
          safe &&
          ordered.some((statement, index) => statement !== run[index])
        ) {
          return {
            start: run[0].getStart(sourceFile),
            end: run.at(-1).end,
            newText: ordered
              .map((statement) =>
                source.slice(statement.getStart(sourceFile), statement.end),
              )
              .join(newline),
            title: "Sort type-only imports",
          };
        }
      }
    }
  }

  if (ruleId === "import-grouping") {
    const statements = sourceFile.statements;
    const currentIndex = statements.findIndex(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        statement.getStart(sourceFile) <= start &&
        statement.end >= end,
    );
    const previous = statements[currentIndex - 1];
    const current = statements[currentIndex];
    if (
      currentIndex > 0 &&
      ts.isImportDeclaration(previous) &&
      ts.isImportDeclaration(current) &&
      ts.isStringLiteralLike(previous.moduleSpecifier) &&
      ts.isStringLiteralLike(current.moduleSpecifier) &&
      importGroup(previous.moduleSpecifier.text) !==
        importGroup(current.moduleSpecifier.text)
    ) {
      const separator = source.slice(
        previous.end,
        current.getStart(sourceFile),
      );
      const lineBreak = separator.match(/\r\n|[\r\n\u2028\u2029]/u)?.[0];
      if (
        /^[\t \r\n\u2028\u2029]*$/u.test(separator) &&
        !importSeparatorHasBlankLine(separator)
      ) {
        const newline =
          lineBreak ?? source.match(/\r\n|[\r\n\u2028\u2029]/u)?.[0] ?? "\n";
        return {
          start: previous.end,
          end: current.getStart(sourceFile),
          newText: lineBreak
            ? separator.replace(lineBreak, lineBreak + lineBreak)
            : newline + newline,
          title: "Separate import groups",
        };
      }
    }
  }

  if (ruleId === "duplicate-import" && ts.isStringLiteralLike(candidate)) {
    const current = candidate.parent;
    if (
      ts.isImportDeclaration(current) &&
      current.moduleSpecifier === candidate &&
      current.importClause?.namedBindings &&
      ts.isNamedImports(current.importClause.namedBindings) &&
      !current.importClause.name &&
      !current.assertClause &&
      !current.attributes
    ) {
      const statements = sourceFile.statements;
      const currentIndex = statements.indexOf(current);
      const previous = statements[currentIndex - 1];
      if (
        previous &&
        ts.isImportDeclaration(previous) &&
        previous.moduleSpecifier.text === candidate.text &&
        previous.importClause?.namedBindings &&
        ts.isNamedImports(previous.importClause.namedBindings) &&
        !previous.importClause.name &&
        previous.importClause.isTypeOnly === current.importClause.isTypeOnly &&
        !previous.assertClause &&
        !previous.attributes
      ) {
        const firstBindings = previous.importClause.namedBindings;
        const secondBindings = current.importClause.namedBindings;
        const localNames = new Set(
          firstBindings.elements.map((element) => element.name.text),
        );
        const hasCollision = secondBindings.elements.some((element) =>
          localNames.has(element.name.text),
        );
        const separator = source.slice(
          previous.end,
          current.getStart(sourceFile),
        );
        if (
          !hasCollision &&
          /^[\t \r\n]*$/u.test(separator) &&
          !hasCommentTrivia(
            sourceFile,
            previous.getStart(sourceFile),
            current.end,
          )
        ) {
          const elements = [
            ...firstBindings.elements,
            ...secondBindings.elements,
          ].map((element) => element.getText(sourceFile));
          const typeOnly = previous.importClause.isTypeOnly;
          const semicolon =
            source.slice(previous.end - 1, previous.end) === ";";
          return {
            start: previous.getStart(sourceFile),
            end: current.end,
            newText:
              "import" +
              (typeOnly ? " type" : "") +
              " { " +
              elements.join(", ") +
              " } from " +
              previous.moduleSpecifier.getText(sourceFile) +
              (semicolon ? ";" : ""),
            title: "Merge duplicate named imports",
          };
        }
      }
    }
  }

  if (ruleId === "prefer-template-literal") {
    const operands = [];
    if (
      ts.isBinaryExpression(candidate) &&
      flattenLiteralConcatenation(candidate, operands) &&
      operands.some(ts.isStringLiteralLike) &&
      !hasCommentTrivia(
        sourceFile,
        candidate.getStart(sourceFile),
        candidate.end,
      )
    ) {
      let template = "`";
      for (const operand of operands) {
        if (ts.isStringLiteralLike(operand)) {
          template += escapeTemplateText(operand.text);
        } else {
          template += `\u0024{${operand.getText(sourceFile)}}`;
        }
      }
      return {
        start: candidate.getStart(sourceFile),
        end: candidate.end,
        newText: template + "`",
        title: "Convert concatenation to a template literal",
      };
    }
    if (ts.isBinaryExpression(candidate)) {
      const replacement = typedTemplateReplacement(
        source,
        filePath,
        candidate.getStart(sourceFile),
        candidate.end,
      );
      if (replacement !== undefined) {
        return {
          start: candidate.getStart(sourceFile),
          end: candidate.end,
          newText: replacement,
          title: "Convert concatenation to a template literal",
        };
      }
    }
  }

  if (
    ruleId === "empty-spread" &&
    candidate.getStart(sourceFile) === start &&
    candidate.end === end
  ) {
    return emptyObjectSpreadFix(candidate, sourceFile);
  }

  return undefined;
}

function evaluateSafeQuickFix(source, filePath, ruleId, start, end) {
  if (
    typeof source !== "string" ||
    typeof filePath !== "string" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > source.length
  ) {
    return {
      fix: undefined,
      fixable: false,
      confidence: "LOW",
      reason:
        "The finding has an invalid source range or file path; no edit is proposed.",
    };
  }

  const fix = getSafeQuickFix(source, filePath, ruleId, start, end);
  if (fix) {
    return {
      fix,
      fixable: true,
      confidence: "HIGH",
      reason:
        "The finding matched a rule-specific transformation with conservative syntax and source-preservation guards. This is not a proof of whole-program correctness.",
    };
  }

  return {
    fix: undefined,
    fixable: false,
    confidence: "LOW",
    reason:
      "No fully guarded automatic transformation matched this exact syntax range. Keep this finding for manual review.",
  };
}

/**
 * Explain whether one analyzer finding has a conservative automatic fix.
 */
export function assessSafeQuickFix(source, filePath, ruleId, start, end) {
  const { fix, ...assessment } = evaluateSafeQuickFix(
    source,
    filePath,
    ruleId,
    start,
    end,
  );
  return { ruleId, start, end, ...assessment };
}

export function getSafeQuickFixes(source, filePath, findings) {
  try {
    return createSafeFixPlan(source, filePath, findings).fixes.map(
      ({ ruleId, ...fix }) => fix,
    );
  } catch {
    return [];
  }
}

function quickFixesOverlap(left, right) {
  return (
    left.start === right.start ||
    (left.start < right.end && right.start < left.end)
  );
}

/**
 * Build a deterministic, previewable plan for analyzer fixes.
 *
 * Every fix is tied to the exact source snapshot used during analysis. Any
 * later source change invalidates the complete plan rather than risking stale
 * offsets being applied to unrelated text.
 */
// Rebind the snapshot independently so stale or fabricated findings cannot
// remove used bindings. Runtime imports must retain module evaluation.
function bindImportFixSnapshot(source, filePath, nativeJs) {
  const absolute = path.resolve(filePath);
  const options = {
    allowJs: nativeJs,
    noLib: true,
    noResolve: true,
    types: [],
    jsx: ts.JsxEmit.Preserve,
  };
  const host = ts.createCompilerHost(options);
  const tree = ts.createSourceFile(
    absolute,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(filePath),
  );
  if (tree.parseDiagnostics.length) return;
  // Direct eval can read lexical imports invisibly to the compiler. Also
  // refuse JSX (implicit classic JSX factory bindings).
  let opaque = false;
  function inspect(node) {
    if (
      (ts.isIdentifier(node) && node.text === "eval") ||
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    )
      opaque = true;
    if (!opaque) ts.forEachChild(node, inspect);
  }
  inspect(tree);
  if (opaque) return;
  host.getSourceFile = (name) =>
    path.resolve(name) === absolute ? tree : undefined;
  const program = ts.createProgram([absolute], options, host);
  const checker = program.getTypeChecker();
  const referenced = referencedSymbols([tree], checker);
  // Export specifiers can have their own alias symbol.
  for (const statement of tree.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.moduleSpecifier ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    )
      continue;
    for (const element of statement.exportClause.elements) {
      const symbol = checker.getExportSpecifierLocalTargetSymbol(element);
      if (symbol) referenced.add(symbol);
    }
  }
  return { tree, checker, referenced };
}

function aggressiveUnusedImportFix(source, filePath, finding, cache) {
  const typeScript = /\.(?:ts|tsx|mts|cts)$/iu.test(filePath);
  const nativeJs = /\.(?:js|mjs)$/iu.test(filePath);
  if (finding.ruleId !== "unused-import" || (!typeScript && !nativeJs)) return;
  if (!Object.hasOwn(cache, "snapshot")) {
    cache.snapshot = bindImportFixSnapshot(source, filePath, nativeJs);
  }
  if (!cache.snapshot) return;
  const { tree, checker, referenced } = cache.snapshot;
  for (const statement of tree.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !statement.importClause ||
      statement.attributes ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const clause = statement.importClause;
    const named = clause.namedBindings;
    const names = [
      ...(clause.name ? [clause.name] : []),
      ...(named && ts.isNamedImports(named)
        ? named.elements.map((element) => element.name)
        : named && ts.isNamespaceImport(named)
          ? [named.name]
          : []),
    ];
    const name = names.find(
      (item) =>
        item.getStart(tree) === finding.start && item.end === finding.end,
    );
    if (!name) continue;
    const explicitlyTypeOnly =
      clause.isTypeOnly ||
      (ts.isImportSpecifier(name.parent) && name.parent.isTypeOnly);
    // TypeScript may erase an unused runtime import altogether. Removing
    // an individual binding is supported only when another binding remains
    // in the declaration; converting a sole TS value import to a side-effect
    // import could introduce evaluation that the compiler previously erased.
    if (typeScript && !explicitlyTypeOnly && names.length === 1) return;
    if (nativeJs && explicitlyTypeOnly) return;
    const symbol = checker.getSymbolAtLocation(name);
    if (!symbol || referenced.has(symbol)) return;
    const start = statement.getStart(tree);
    if (hasCommentTrivia(tree, start, statement.end)) return;
    // JSDoc references are not traversed by forEachChild. Refuse ambiguous
    // references rather than removing a type used only in a documentation tag.
    const outside = source.slice(0, start) + source.slice(statement.end);
    if (outside.includes("/**") && outside.includes(name.text)) return;
    if (names.length === 1) {
      if (nativeJs) {
        // An unused binding does not imply that its module has no effects.
        // Keep module loading at precisely the same position in the file.
        return {
          start: clause.getStart(tree),
          end: statement.moduleSpecifier.getStart(tree),
          newText: "",
          title: "Remove unused import binding and retain module evaluation",
        };
      }
      // Inline type specifiers can retain an empty runtime import under
      // verbatimModuleSyntax. Leave this ambiguous single-binding case alone.
      if (!clause.isTypeOnly) return;
      // Preserve module status when this is the only module marker.
      if (
        !tree.statements.some(
          (other) =>
            other !== statement &&
            ((ts.isImportDeclaration(other) &&
              !other.importClause?.isTypeOnly) ||
              ts.isImportEqualsDeclaration(other) ||
              ts.isExportDeclaration(other) ||
              ts.isExportAssignment(other) ||
              other.modifiers?.some(
                (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
              )),
        )
      )
        return;
      return {
        start,
        end: statement.end,
        newText: "",
        title: "Remove unused type-only import",
      };
    }
    if (clause.name === name && named && !clause.isTypeOnly) {
      return {
        start: name.getStart(tree),
        end: named.getStart(tree),
        newText: "",
        title: "Remove unused default import binding",
      };
    }
    if (!named) return;
    if (
      ts.isNamespaceImport(named) ||
      (ts.isNamedImports(named) && named.elements.length === 1)
    ) {
      if (!clause.name || clause.isTypeOnly) return;
      return {
        start: clause.name.end,
        end: named.end,
        newText: "",
        title: "Remove unused secondary import binding",
      };
    }
    if (!ts.isNamedImports(named)) return;
    // A TS inline type removal must retain its containing declaration.
    const elements = named.elements;
    const index = elements.findIndex((element) => element.name === name);
    if (index < 0) return;
    // Remove the adjacent separator while leaving other bindings untouched.
    const from =
      index === 0 ? elements[0].getStart(tree) : elements[index - 1].end;
    const to = index === 0 ? elements[1].getStart(tree) : elements[index].end;
    return {
      start: from,
      end: to,
      newText: "",
      title: "Remove unused import binding",
    };
  }
}

export function createSafeFixPlan(source, filePath, findings, config = {}) {
  if (typeof source !== "string") {
    throw new TypeError("Source code must be a string.");
  }
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("A source file path is required.");
  }

  const sourceHash = createHash("sha256").update(source, "utf8").digest("hex");
  const plan = {
    version: 1,
    sourceHash,
    sourceLength: source.length,
    fixes: [],
    conflicts: [],
    assessments: [],
    invalidFindings: false,
  };

  if (
    !Array.isArray(findings) ||
    findings.some(
      (finding) =>
        !finding ||
        typeof finding.ruleId !== "string" ||
        !Number.isSafeInteger(finding.start) ||
        !Number.isSafeInteger(finding.end),
    )
  ) {
    plan.invalidFindings = true;
    plan.planHash = safeFixPlanIntegrity(plan);
    return plan;
  }

  const candidates = [];
  const seen = new Map();
  const importFixCache = {};
  for (const [assessmentIndex, finding] of findings.entries()) {
    if (!allowsRuleFix(config, finding.ruleId)) {
      plan.assessments.push({
        ruleId: finding.ruleId,
        start: finding.start,
        end: finding.end,
        fixable: false,
        confidence: "LOW",
        reason: "Automatic edit blocked by rule approval policy.",
      });
      continue;
    }
    const aggressiveFix =
      config.mode === "aggressive"
        ? aggressiveUnusedImportFix(source, filePath, finding, importFixCache)
        : undefined;
    const assessment = aggressiveFix
      ? {
          fixable: true,
          confidence: "HIGH",
          reason:
            "Explicit aggressive mode permits removing this unused import binding while preserving required module loading.",
          fix: aggressiveFix,
        }
      : evaluateSafeQuickFix(
          source,
          filePath,
          finding.ruleId,
          finding.start,
          finding.end,
        );
    plan.assessments.push({
      ruleId: finding.ruleId,
      start: finding.start,
      end: finding.end,
      fixable: assessment.fixable,
      confidence: assessment.confidence,
      reason: assessment.reason,
    });
    if (!assessment.fix) continue;

    const key = `${assessment.fix.start}:${assessment.fix.end}:${assessment.fix.newText}`;
    const existingIndex = seen.get(key);
    if (existingIndex !== undefined) {
      candidates[existingIndex].assessmentIndexes.push(assessmentIndex);
      continue;
    }

    seen.set(key, candidates.length);
    candidates.push({
      ...assessment.fix,
      ruleId: finding.ruleId,
      assessmentIndexes: [assessmentIndex],
    });
  }
  candidates.sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );

  const conflicted = new Set();
  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex++) {
    const left = candidates[leftIndex];
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < candidates.length;
      rightIndex++
    ) {
      const right = candidates[rightIndex];
      if (right.start > left.end) break;
      if (!quickFixesOverlap(left, right)) continue;

      conflicted.add(leftIndex);
      conflicted.add(rightIndex);
      for (const assessmentIndex of [
        ...left.assessmentIndexes,
        ...right.assessmentIndexes,
      ]) {
        plan.assessments[assessmentIndex] = {
          ...plan.assessments[assessmentIndex],
          fixable: false,
          confidence: "LOW",
          reason:
            "This candidate overlaps another automatic edit. All conflicting edits are excluded from batch application.",
        };
      }
      plan.conflicts.push({
        reason: "overlapping-edits",
        first: {
          ruleId: left.ruleId,
          title: left.title,
          start: left.start,
          end: left.end,
        },
        second: {
          ruleId: right.ruleId,
          title: right.title,
          start: right.start,
          end: right.end,
        },
      });
    }
  }

  plan.fixes = candidates
    .filter((_, index) => !conflicted.has(index))
    .map(({ assessmentIndexes, ...fix }) => fix);
  plan.planHash = safeFixPlanIntegrity(plan);
  return plan;
}
function safeFixPlanIntegrity(plan) {
  const payload = {
    version: plan.version,
    sourceHash: plan.sourceHash,
    sourceLength: plan.sourceLength,
    invalidFindings: plan.invalidFindings === true,
    assessments: plan.assessments.map((assessment) => [
      assessment.ruleId,
      assessment.start,
      assessment.end,
      assessment.fixable,
      assessment.confidence,
      assessment.reason,
    ]),
    fixes: plan.fixes.map((fix) =>
      fix
        ? [fix.start, fix.end, fix.newText, fix.title, fix.ruleId ?? null]
        : null,
    ),
    conflicts: plan.conflicts.map((conflict) => [
      conflict?.reason,
      conflict?.first?.ruleId,
      conflict?.first?.start,
      conflict?.first?.end,
      conflict?.second?.ruleId,
      conflict?.second?.start,
      conflict?.second?.end,
    ]),
  };
  return createHash("sha256")
    .update(JSON.stringify(payload), "utf8")
    .digest("hex");
}

/**
 * Apply a previously reviewed fix plan to its exact source snapshot.
 * The caller receives new text; this function never performs filesystem I/O.
 */
export function applySafeFixPlan(source, plan) {
  if (typeof source !== "string") {
    throw new TypeError("Source code must be a string.");
  }
  if (
    !plan ||
    plan.version !== 1 ||
    typeof plan.sourceHash !== "string" ||
    typeof plan.planHash !== "string" ||
    !Number.isSafeInteger(plan.sourceLength) ||
    !Array.isArray(plan.fixes) ||
    !Array.isArray(plan.conflicts) ||
    !Array.isArray(plan.assessments)
  ) {
    throw new TypeError("A valid Cleanser safe-fix plan is required.");
  }

  let actualPlanHash;
  try {
    actualPlanHash = safeFixPlanIntegrity(plan);
  } catch {
    throw new TypeError("Safe-fix plan contains invalid edit data.");
  }
  if (actualPlanHash !== plan.planHash) {
    throw new Error(
      "Safe-fix plan integrity check failed: the plan was modified. No changes were applied.",
    );
  }

  if (
    source.length !== plan.sourceLength ||
    createHash("sha256").update(source, "utf8").digest("hex") !==
      plan.sourceHash
  ) {
    throw new Error(
      "Safe-fix plan is stale: source changed after analysis or preview. Re-run analysis before applying fixes.",
    );
  }
  if (plan.invalidFindings) {
    throw new Error("Safe-fix plan contains invalid analysis findings.");
  }

  const fixes = [...plan.fixes];
  for (const fix of fixes) {
    if (
      !fix ||
      !Number.isSafeInteger(fix.start) ||
      !Number.isSafeInteger(fix.end) ||
      fix.start < 0 ||
      fix.end < fix.start ||
      fix.end > source.length ||
      typeof fix.newText !== "string" ||
      typeof fix.title !== "string"
    ) {
      throw new TypeError("Safe-fix plan contains an invalid edit.");
    }
  }
  fixes.sort((left, right) => left.start - right.start || left.end - right.end);
  for (let index = 1; index < fixes.length; index++) {
    if (quickFixesOverlap(fixes[index - 1], fixes[index])) {
      throw new Error(
        "Safe-fix plan contains overlapping edits. No changes were applied.",
      );
    }
  }

  let updated = source;
  for (const fix of fixes.reverse()) {
    updated =
      updated.slice(0, fix.start) + fix.newText + updated.slice(fix.end);
  }
  return updated;
}

function analyzeComments(sourceFile, root, findings) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    sourceFile.languageVariant,
    sourceFile.text,
  );
  const commentKinds = new Set([
    ts.SyntaxKind.SingleLineCommentTrivia,
    ts.SyntaxKind.MultiLineCommentTrivia,
  ]);
  // The scanner cannot infer regex or template continuation context on its own.
  // Skip parser-confirmed literal ranges before scanning their contents as trivia.
  const literalRanges = [];
  function collectLiteralRanges(node) {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isRegularExpressionLiteral(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail ||
      node.kind === ts.SyntaxKind.JsxText ||
      node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces
    ) {
      const start =
        node.kind === ts.SyntaxKind.JsxText ||
        node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces
          ? node.pos
          : node.getStart(sourceFile);
      literalRanges.push([start, node.end]);
      return;
    }
    ts.forEachChild(node, collectLiteralRanges);
  }
  collectLiteralRanges(sourceFile);
  literalRanges.sort((left, right) => left[0] - right[0]);
  let literalIndex = 0;
  const seenComments = new Set();
  const today = new Date().toISOString().slice(0, 10);

  while (scanner.getTextPos() < sourceFile.text.length) {
    const position = scanner.getTextPos();
    while (
      literalIndex < literalRanges.length &&
      literalRanges[literalIndex][1] <= position
    )
      literalIndex++;
    const range = literalRanges[literalIndex];
    if (range && position >= range[0] && position < range[1]) {
      scanner.setTextPos(range[1]);
      continue;
    }
    const kind = scanner.scan();
    if (kind === ts.SyntaxKind.EndOfFileToken) break;
    if (!commentKinds.has(kind)) continue;

    const raw = scanner.getTokenText();
    const start = scanner.getTokenPos();
    const end = scanner.getTextPos();
    const commentText = raw.startsWith("//")
      ? raw.slice(2)
      : raw.slice(2, -2).replace(/^\*/, "");
    const body = commentText
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\*\s?/, "").trim())
      .join("\n")
      .trim();
    const push = (ruleId, message) => {
      findings.push(
        createFinding(
          sourceFile,
          root,
          ruleId,
          { getStart: () => start, getEnd: () => end },
          message,
        ),
      );
    };

    if (!body) {
      push("empty-comment");
      continue;
    }

    const todoDueDate = body.match(/\bTODO\s*\[due:\s*(\d{4}-\d{2}-\d{2})\]/i);
    const dueDateIsValid =
      todoDueDate &&
      !Number.isNaN(Date.parse(todoDueDate[1])) &&
      new Date(`${todoDueDate[1]}T00:00:00.000Z`)
        .toISOString()
        .startsWith(todoDueDate[1]);
    if (dueDateIsValid && todoDueDate[1] < today) {
      push("outdated-todo", "TODO due date has passed.");
    }
    if (/\bFIXME\b/i.test(body)) push("fixme-comment");

    const normalized = body.replace(/\s+/g, " ").toLowerCase();
    if (
      normalized.length >= 24 &&
      !/^(?:copyright|licensed under|spdx-license-identifier)/i.test(normalized)
    ) {
      if (seenComments.has(normalized)) {
        push("duplicate-comment");
      } else {
        seenComments.add(normalized);
      }
    }

    if (isLikelyCommentedCode(body)) {
      push("commented-out-code");
    }
  }
}

// Require a valid statement with recognizable code syntax. Natural-language
// sentences such as "return to the previous page" are not code evidence.
function isLikelyCommentedCode(body) {
  if (
    !/^(?:const|let|var|import|export|function|class|if|for|while|switch|return|throw)\b/u.test(
      body,
    )
  )
    return false;
  if (body.length > 8192 || /^(?:\s*`{3}|\s*@)/u.test(body)) return false;
  const parsed = ts.createSourceFile(
    "comment.ts",
    body,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  if (parsed.parseDiagnostics.length || !parsed.statements.length) return false;
  return parsed.statements.some((statement) => {
    if (ts.isVariableStatement(statement))
      return statement.declarationList.declarations.some((d) =>
        Boolean(d.initializer),
      );
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
      return Boolean(statement.moduleSpecifier);
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
      return Boolean(
        statement.name &&
        (ts.isClassDeclaration(statement) ? statement.members : statement.body),
      );
    if (
      ts.isIfStatement(statement) ||
      ts.isForStatement(statement) ||
      ts.isWhileStatement(statement) ||
      ts.isSwitchStatement(statement)
    )
      return true;
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement))
      return Boolean(
        statement.expression && /;\s*$/u.test(statement.getText(parsed)),
      );
    return false;
  });
}

function modifierNames(node) {
  return (
    (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)?.map(
      (modifier) => modifier.kind,
    ) ?? []
  );
}

function hasValueReturn(node) {
  let found = false;
  function visit(candidate) {
    if (found || (candidate !== node && ts.isFunctionLike(candidate))) return;
    if (ts.isReturnStatement(candidate) && candidate.expression) {
      found = true;
      return;
    }
    ts.forEachChild(candidate, visit);
  }
  if (node.body) visit(node.body);
  return found;
}

function analyzeDocumentation(node, push, targets) {
  const kind = targets.get(node);
  if (!kind) return;
  const isFunctionDeclaration =
    kind === "function" && Array.isArray(node.parameters);
  const docs = node.jsDoc ?? [];
  const tags = docs.flatMap((doc) => [...(doc.tags ?? [])]);
  const descriptions = docs
    .map((doc) =>
      typeof doc.comment === "string"
        ? doc.comment.trim()
        : Array.isArray(doc.comment)
          ? doc.comment
              .map((part) => part.text ?? "")
              .join("")
              .trim()
          : "",
    )
    .filter(Boolean);
  if (descriptions.length === 0) {
    push(
      kind === "function"
        ? "missing-function-documentation"
        : "missing-public-documentation",
      node.name ?? node,
    );
  }
  if (!isFunctionDeclaration) return;

  const parameterNames = node.parameters
    .map((parameter) => parameter.name)
    .filter(ts.isIdentifier)
    .map((name) => name.text);
  const documentedParameters = new Set();
  for (const tag of tags) {
    if (!ts.isJSDocParameterTag(tag)) continue;
    const name = tag.name.getText().split(".")[0];
    documentedParameters.add(name);
  }

  const hasDocumentation = docs.length > 0;
  if (hasDocumentation) {
    const missingParameters = parameterNames.filter(
      (name) => !documentedParameters.has(name),
    );
    if (missingParameters.length > 0) {
      push(
        "missing-parameter-documentation",
        node.name ?? node,
        `Missing @param documentation for: ${missingParameters.join(", ")}.`,
      );
    }
    const hasReturns = tags.some(
      (tag) =>
        ts.isJSDocReturnTag(tag) ||
        ["return", "returns"].includes(tag.tagName.text.toLowerCase()),
    );
    if (hasValueReturn(node) && !hasReturns) {
      push("missing-return-documentation", node.name ?? node);
    }
  }
}

// Bound compile-time arithmetic and leave throwing expressions unevaluated.
function evaluateConstant(node) {
  try {
    const value = evaluateConstantNode(node);
    if (typeof value === "bigint" && value.toString(2).length > 4096)
      return undefined;
    if (typeof value === "string" && value.length > 1000000) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

function evaluateConstantNode(node) {
  if (ts.isParenthesizedExpression(node))
    return evaluateConstant(node.expression);
  if (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return evaluateConstant(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    const condition = evaluateConstant(node.condition);
    if (condition === undefined) return undefined;
    return evaluateConstant(condition ? node.whenTrue : node.whenFalse);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll("_", ""));
  if (ts.isBigIntLiteral(node)) {
    const text = node.text.replaceAll("_", "").replace(/n$/u, "");
    return text.length <= 256 ? BigInt(text) : undefined;
  }

  if (ts.isPrefixUnaryExpression(node)) {
    const value = evaluateConstant(node.operand);
    if (value === undefined) return undefined;
    switch (node.operator) {
      case ts.SyntaxKind.ExclamationToken:
        return !value;
      case ts.SyntaxKind.PlusToken:
        return +value;
      case ts.SyntaxKind.MinusToken:
        return -value;
      case ts.SyntaxKind.TildeToken:
        return ~value;
      default:
        return undefined;
    }
  }

  if (!ts.isBinaryExpression(node)) return undefined;
  const left = evaluateConstant(node.left);
  if (left === undefined) return undefined;
  if (
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
    !left
  ) {
    return left;
  }
  if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken && left) {
    return left;
  }
  if (
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    left !== null
  ) {
    return left;
  }
  const right = evaluateConstant(node.right);
  if (right === undefined) return undefined;

  if (typeof left === "bigint" && typeof right === "bigint") {
    if (
      node.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken &&
      (right < 0n ||
        right > 1024n ||
        BigInt(left.toString(2).length) * right > 4096n)
    )
      return undefined;
  }
  switch (node.operatorToken.kind) {
    case ts.SyntaxKind.PlusToken:
      return left + right;
    case ts.SyntaxKind.MinusToken:
      return left - right;
    case ts.SyntaxKind.AsteriskToken:
      return left * right;
    case ts.SyntaxKind.SlashToken:
      return left / right;
    case ts.SyntaxKind.PercentToken:
      return left % right;
    case ts.SyntaxKind.AsteriskAsteriskToken:
      return left ** right;
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
      return left === right;
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return left !== right;
    case ts.SyntaxKind.LessThanToken:
      return left < right;
    case ts.SyntaxKind.LessThanEqualsToken:
      return left <= right;
    case ts.SyntaxKind.GreaterThanToken:
      return left > right;
    case ts.SyntaxKind.GreaterThanEqualsToken:
      return left >= right;
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return left && right;
    case ts.SyntaxKind.BarBarToken:
      return left || right;
    case ts.SyntaxKind.QuestionQuestionToken:
      return left ?? right;
    default:
      return undefined;
  }
}

function isNumericMathExpression(node) {
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node))
    return isNumericMathExpression(node.expression);
  if (ts.isPrefixUnaryExpression(node)) {
    return (
      [
        ts.SyntaxKind.PlusToken,
        ts.SyntaxKind.MinusToken,
        ts.SyntaxKind.TildeToken,
      ].includes(node.operator) && isNumericMathExpression(node.operand)
    );
  }
  return (
    ts.isBinaryExpression(node) &&
    [
      ts.SyntaxKind.PlusToken,
      ts.SyntaxKind.MinusToken,
      ts.SyntaxKind.AsteriskToken,
      ts.SyntaxKind.SlashToken,
      ts.SyntaxKind.PercentToken,
      ts.SyntaxKind.AsteriskAsteriskToken,
    ].includes(node.operatorToken.kind) &&
    isNumericMathExpression(node.left) &&
    isNumericMathExpression(node.right)
  );
}

function isDeclaredArray(node, checker) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isArrayLiteralExpression(node)) return true;
  if (!ts.isIdentifier(node)) return false;
  return (checker.getSymbolAtLocation(node)?.declarations ?? []).some(
    (declaration) => {
      if (
        !ts.isVariableDeclaration(declaration) &&
        !ts.isParameter(declaration)
      )
        return false;
      const type = declaration.type;
      if (
        type &&
        (ts.isArrayTypeNode(type) ||
          ts.isTupleTypeNode(type) ||
          (ts.isTypeOperatorNode(type) &&
            type.operator === ts.SyntaxKind.ReadonlyKeyword &&
            (ts.isArrayTypeNode(type.type) || ts.isTupleTypeNode(type.type))))
      )
        return true;
      return (
        ts.isVariableDeclaration(declaration) &&
        declaration.initializer &&
        ts.isArrayLiteralExpression(declaration.initializer)
      );
    },
  );
}

function hasUncertainNullableAnnotation(node, checker) {
  if (!ts.isIdentifier(node)) return false;
  const declarations = checker.getSymbolAtLocation(node)?.declarations ?? [];
  const uncertain = (type) => {
    if (ts.isUnionTypeNode(type)) return type.types.some(uncertain);
    if (ts.isParenthesizedTypeNode(type)) return uncertain(type.type);
    return (
      [
        ts.SyntaxKind.UndefinedKeyword,
        ts.SyntaxKind.AnyKeyword,
        ts.SyntaxKind.UnknownKeyword,
        ts.SyntaxKind.VoidKeyword,
      ].includes(type.kind) ||
      (ts.isLiteralTypeNode(type) &&
        type.literal.kind === ts.SyntaxKind.NullKeyword) ||
      ts.isTypeReferenceNode(type)
    );
  };
  return declarations.some(
    (declaration) => declaration.type && uncertain(declaration.type),
  );
}

function provenNonNullAssertion(node, checker) {
  const value = node.expression;
  if (
    ts.isStringLiteralLike(value) ||
    ts.isNumericLiteral(value) ||
    ts.isBigIntLiteral(value) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(value.kind)
  )
    return true;
  if (!ts.isIdentifier(value)) return false;
  const declarations = checker.getSymbolAtLocation(value)?.declarations ?? [];
  return declarations.some(
    (declaration) =>
      declaration.type &&
      [
        ts.SyntaxKind.StringKeyword,
        ts.SyntaxKind.NumberKeyword,
        ts.SyntaxKind.BooleanKeyword,
        ts.SyntaxKind.BigIntKeyword,
        ts.SyntaxKind.SymbolKeyword,
      ].includes(declaration.type.kind),
  );
}

function numericMathValue(node) {
  if (!ts.isBinaryExpression(node) || !isNumericMathExpression(node))
    return undefined;
  const value = evaluateConstant(node);
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function isConstantExpressionNode(node) {
  return (
    ts.isBinaryExpression(node) ||
    ts.isPrefixUnaryExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isConditionalExpression(node)
  );
}

function isFunctionBody(block) {
  return ts.isFunctionLike(block.parent) && block.parent.body === block;
}

function isTerminatingStatement(statement) {
  if (
    ts.isReturnStatement(statement) ||
    ts.isThrowStatement(statement) ||
    ts.isBreakStatement(statement) ||
    ts.isContinueStatement(statement)
  ) {
    return true;
  }
  if (ts.isBlock(statement)) {
    const last = statement.statements.at(-1);
    return Boolean(last && isTerminatingStatement(last));
  }
  return (
    ts.isIfStatement(statement) &&
    statement.elseStatement !== undefined &&
    isTerminatingStatement(statement.thenStatement) &&
    isTerminatingStatement(statement.elseStatement)
  );
}

// Only expressions whose evaluation is known not to invoke user code or
// throw are eligible. In particular, unary numeric coercion of an object
// can call a modified prototype; unary plus on a BigInt throws.
function isPureLiteralExpression(node) {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return isPureLiteralExpression(node.expression);
  }
  if (
    ts.isBigIntLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isStringLiteralLike(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return true;
  }
  if (ts.isVoidExpression(node) || ts.isTypeOfExpression(node)) {
    return isPureLiteralExpression(node.expression);
  }
  if (ts.isPrefixUnaryExpression(node)) {
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      return isPureLiteralExpression(node.operand);
    }
    let operand = node.operand;
    while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
    if (
      ts.isBigIntLiteral(operand) &&
      (node.operator === ts.SyntaxKind.MinusToken ||
        node.operator === ts.SyntaxKind.TildeToken)
    ) {
      return true;
    }
    return evaluateConstant(node) !== undefined;
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.every(
      (element) =>
        !ts.isSpreadElement(element) &&
        (ts.isOmittedExpression(element) || isPureLiteralExpression(element)),
    );
  }
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(
      (property) =>
        ts.isPropertyAssignment(property) &&
        !ts.isComputedPropertyName(property.name) &&
        isPureLiteralExpression(property.initializer),
    );
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.CommaToken
  ) {
    return (
      isPureLiteralExpression(node.left) && isPureLiteralExpression(node.right)
    );
  }
  if (ts.isConditionalExpression(node)) {
    const condition = evaluateConstant(node.condition);
    if (condition !== undefined) {
      return isPureLiteralExpression(
        condition ? node.whenTrue : node.whenFalse,
      );
    }
  }
  return evaluateConstant(node) !== undefined;
}

function isRedundantExpressionStatement(node) {
  // Bare string literals may be directives (including custom directives).
  return (
    ts.isExpressionStatement(node) &&
    !ts.isStringLiteral(node.expression) &&
    isPureLiteralExpression(node.expression)
  );
}

function isFinalBareReturn(node) {
  return (
    ts.isReturnStatement(node) &&
    node.expression === undefined &&
    ts.isBlock(node.parent) &&
    node.parent.statements.at(-1) === node &&
    isFunctionBody(node.parent)
  );
}

function insideFunction(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isBlock(parent) && isFunctionBody(parent)) return true;
  }
  return false;
}

function redundantStatementFix(statement, sourceFile) {
  // A script's expression-statement completion value can be observed by
  // eval/vm. Keep such findings as review candidates, not automatic edits.
  if (!insideFunction(statement)) return undefined;
  const start = statement.getStart(sourceFile);
  const end = statement.end;
  const trailing = sourceFile.text.slice(end).match(/^[^\r\n]*/u)[0];
  // Be deliberately conservative around comment-looking text, including
  // template contents and comments attached to either side of a statement.
  if (
    /\/\/|\/\*/u.test(
      sourceFile.text.slice(statement.getFullStart(), end) + trailing,
    )
  ) {
    return undefined;
  }
  const parent = statement.parent;
  const statements =
    ts.isBlock(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)
      ? parent.statements
      : undefined;
  let newText = ";";
  if (statements) {
    const index = statements.indexOf(statement);
    const previous = statements[index - 1];
    const next = statements[index + 1];
    // A terminator prevents ASI changes and prevents a later string from
    // becoming a directive, even when several neighboring fixes are applied.
    if (
      !next ||
      (!previous && !ts.isExpressionStatement(next)) ||
      (previous &&
        !isRedundantExpressionStatement(previous) &&
        !ts.isStringLiteral(previous.expression ?? previous) &&
        previous.getText(sourceFile).endsWith(";"))
    ) {
      newText = "";
    }
  }
  return {
    start,
    end,
    newText,
    title: ts.isReturnStatement(statement)
      ? "Remove redundant final return"
      : "Remove redundant expression statement",
  };
}

// Only compare expressions whose evaluation cannot invoke user code.
function sameStableCondition(left, right, checker) {
  const unwrap = (node) => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  };
  const local = (node) => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol &&
      (symbol.declarations ?? []).some(
        (declaration) =>
          ts.isParameter(declaration) ||
          (ts.isVariableDeclaration(declaration) &&
            ts.isIdentifier(declaration.name) &&
            ts.isVariableDeclarationList(declaration.parent) &&
            Boolean(declaration.parent.flags & ts.NodeFlags.BlockScoped)),
      )
      ? symbol
      : undefined;
  };
  left = unwrap(left);
  right = unwrap(right);
  if (ts.isIdentifier(left) && ts.isIdentifier(right)) {
    const symbol = local(left);
    return Boolean(symbol && symbol === local(right));
  }
  if (
    (ts.isStringLiteralLike(left) && ts.isStringLiteralLike(right)) ||
    (ts.isNumericLiteral(left) && ts.isNumericLiteral(right)) ||
    (ts.isBigIntLiteral(left) && ts.isBigIntLiteral(right))
  ) {
    return left.text === right.text;
  }
  if (
    [
      ts.SyntaxKind.TrueKeyword,
      ts.SyntaxKind.FalseKeyword,
      ts.SyntaxKind.NullKeyword,
    ].includes(left.kind)
  )
    return left.kind === right.kind;
  if (
    ts.isPrefixUnaryExpression(left) &&
    ts.isPrefixUnaryExpression(right) &&
    left.operator === ts.SyntaxKind.ExclamationToken &&
    right.operator === left.operator
  ) {
    return sameStableCondition(left.operand, right.operand, checker);
  }
  if (
    ts.isBinaryExpression(left) &&
    ts.isBinaryExpression(right) &&
    left.operatorToken.kind === right.operatorToken.kind &&
    [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ].includes(left.operatorToken.kind)
  ) {
    return (
      sameStableCondition(left.left, right.left, checker) &&
      sameStableCondition(left.right, right.right, checker)
    );
  }
  return false;
}

function repeatedLogicalOperand(node, checker) {
  return (
    ts.isBinaryExpression(node) &&
    [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(
      node.operatorToken.kind,
    ) &&
    sameStableCondition(node.left, node.right, checker)
  );
}

function stableLocalSymbol(node, checker) {
  if (!ts.isIdentifier(node)) return undefined;
  const symbol = checker.getSymbolAtLocation(node);
  return symbol &&
    (symbol.declarations ?? []).some(
      (declaration) =>
        ts.isParameter(declaration) ||
        (ts.isVariableDeclaration(declaration) &&
          ts.isIdentifier(declaration.name) &&
          ts.isVariableDeclarationList(declaration.parent) &&
          Boolean(declaration.parent.flags & ts.NodeFlags.BlockScoped)),
    )
    ? symbol
    : undefined;
}

function nullishComparison(node, checker) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isBinaryExpression(node)) return undefined;
  const strictPart = (part) => {
    while (ts.isParenthesizedExpression(part)) part = part.expression;
    if (!ts.isBinaryExpression(part)) return undefined;
    const op = part.operatorToken.kind;
    if (
      op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
      op !== ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      return undefined;
    for (const [identifier, value] of [
      [part.left, part.right],
      [part.right, part.left],
    ]) {
      if (!ts.isIdentifier(identifier)) continue;
      const symbol = stableLocalSymbol(identifier, checker);
      if (!symbol) continue;
      const isNull = value.kind === ts.SyntaxKind.NullKeyword;
      const isUndefined =
        (ts.isVoidExpression(value) &&
          ts.isNumericLiteral(value.expression) &&
          value.expression.text === "0") ||
        (ts.isIdentifier(value) &&
          value.text === "undefined" &&
          !checker.getSymbolAtLocation(value)?.declarations?.length);
      if (isNull || isUndefined) return { symbol, isNull, op };
    }
  };
  if (
    node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
    node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    const left = strictPart(node.left);
    const right = strictPart(node.right);
    const equality = node.operatorToken.kind === ts.SyntaxKind.BarBarToken;
    const expected = equality
      ? ts.SyntaxKind.EqualsEqualsEqualsToken
      : ts.SyntaxKind.ExclamationEqualsEqualsToken;
    if (
      left &&
      right &&
      left.symbol === right.symbol &&
      left.isNull !== right.isNull &&
      left.op === expected &&
      right.op === expected
    )
      return { symbol: left.symbol, checksForNullish: equality };
    return undefined;
  }
  const operator = node.operatorToken.kind;
  if (
    ![
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
    ].includes(operator)
  ) {
    return undefined;
  }
  let identifier;
  if (
    ts.isIdentifier(node.left) &&
    node.right.kind === ts.SyntaxKind.NullKeyword
  ) {
    identifier = node.left;
  } else if (
    ts.isIdentifier(node.right) &&
    node.left.kind === ts.SyntaxKind.NullKeyword
  ) {
    identifier = node.right;
  }
  const symbol = identifier && stableLocalSymbol(identifier, checker);
  return symbol
    ? {
        symbol,
        checksForNullish: operator === ts.SyntaxKind.EqualsEqualsToken,
      }
    : undefined;
}

function conditionChecker(sourceFile, filePath) {
  const options = {
    noLib: true,
    noResolve: true,
    allowJs: true,
    target: ts.ScriptTarget.Latest,
  };
  const host = ts.createCompilerHost(options);
  const absolute = path.resolve(filePath);
  host.getSourceFile = (name) =>
    path.resolve(name) === absolute ? sourceFile : undefined;
  return ts.createProgram([absolute], options, host).getTypeChecker();
}

function containsHoistedDeclaration(node) {
  let found = false;
  function visit(child) {
    if (
      ts.isFunctionDeclaration(child) ||
      (ts.isVariableDeclarationList(child) &&
        !(child.flags & ts.NodeFlags.BlockScoped))
    ) {
      found = true;
      return;
    }
    if (!ts.isFunctionLike(child)) ts.forEachChild(child, visit);
  }
  visit(node);
  return found;
}

function hasAsyncModifier(node) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword,
    )
  );
}

function isUnnecessaryReturnAwait(returnNode) {
  let expression = returnNode.expression;
  while (expression && ts.isParenthesizedExpression(expression)) {
    expression = expression.expression;
  }
  if (!expression || !ts.isAwaitExpression(expression)) return false;

  let current = returnNode.parent;
  while (current && !ts.isFunctionLike(current)) {
    if (
      ts.isTryStatement(current) &&
      (current.catchClause || current.finallyBlock)
    ) {
      return false;
    }
    current = current.parent;
  }
  return Boolean(
    current && hasAsyncModifier(current) && !current.asteriskToken,
  );
}

function isAssignmentTo(node, symbol, checker) {
  if (ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
    const parent = node.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      return true;
    }
    if (
      ts.isPrefixUnaryExpression(parent) ||
      ts.isPostfixUnaryExpression(parent)
    ) {
      return (
        parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken
      );
    }
  }
  return false;
}

function getPropertyName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && node.argumentExpression) {
    if (ts.isStringLiteralLike(node.argumentExpression)) {
      return node.argumentExpression.text;
    }
  }
  return undefined;
}

function getStringValue(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

function hasDynamicValue(node) {
  if (ts.isTemplateExpression(node)) return node.templateSpans.length > 0;
  if (ts.isBinaryExpression(node)) {
    return (
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      (hasDynamicValue(node.left) || hasDynamicValue(node.right))
    );
  }
  return !(
    ts.isStringLiteralLike(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isNumericLiteral(node)
  );
}

function hasUserNamedInput(node) {
  let found = false;
  function visit(candidate) {
    if (
      ts.isIdentifier(candidate) &&
      (/^(?:req|request|params?|query|input|user|filename|filepath|url)$/i.test(
        candidate.text,
      ) ||
        /(?:user|request|param|query|input|upload)/i.test(candidate.text))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(candidate, visit);
  }
  visit(node);
  return found;
}

function hasShellEnabledOptions(node) {
  return node.arguments.some(
    (argument) =>
      ts.isObjectLiteralExpression(argument) &&
      argument.properties.some(
        (property) =>
          ts.isPropertyAssignment(property) &&
          getPropertyName(property.name) === "shell" &&
          property.initializer.kind === ts.SyntaxKind.TrueKeyword,
      ),
  );
}

function getPermissionMode(call) {
  const operation = getPropertyName(call.expression);
  const optionsArgument = call.arguments.find(ts.isObjectLiteralExpression);
  if (optionsArgument) {
    for (const property of optionsArgument.properties) {
      if (
        ts.isPropertyAssignment(property) &&
        getPropertyName(property.name) === "mode" &&
        ts.isNumericLiteral(property.initializer)
      ) {
        return Number(property.initializer.text);
      }
    }
  }

  const modeIndex =
    operation === "open" ? 2 : operation === "writeFile" ? 2 : 1;
  const mode = call.arguments[modeIndex];
  return mode && ts.isNumericLiteral(mode) ? Number(mode.text) : undefined;
}

function isPlausibleCredential(value) {
  const normalized = value.trim();
  return (
    normalized.length >= 8 &&
    !/^(?:your|example|sample|placeholder|change.?me|replace|dummy|test|xxx+|123456)(?:[_-].*)?$/i.test(
      normalized,
    )
  );
}

function hasNestedRegexQuantifier(value) {
  const source = value.startsWith("/")
    ? value.slice(1, value.lastIndexOf("/"))
    : value;
  const quantifiedGroup =
    /\((?:\\.|[^()\\])*(?:[*+]|\{\d+,?\d*\})(?:\\.|[^()\\])*\)(?:[*+]|\{\d+,?\d*\})/u;
  const repeatedAlternation =
    /\((?:\\.|[^()\\])*\|(?:\\.|[^()\\])*\)(?:[*+]|\{\d+,?\d*\})/u;
  return quantifiedGroup.test(source) || repeatedAlternation.test(source);
}
function containsPrivateKey(value) {
  const match = value.match(
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s*([A-Za-z0-9+/=\r\n]+)\s*-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  );
  return Boolean(match && match[1].replace(/\s/g, "").length >= 64);
}

function classifyCredential(name, value) {
  const normalizedName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (/password|passwd|pwd/.test(normalizedName)) {
    return isPlausibleCredential(value) ? "hardcoded-password" : undefined;
  }
  if (/apikey|accesskey|clientsecret|secret|token/.test(normalizedName)) {
    return isPlausibleCredential(value) ? "hardcoded-api-key" : undefined;
  }
  return undefined;
}

function addCredentialFindings(name, initializer, push) {
  const value = getStringValue(initializer);
  if (value === undefined) return;
  if (containsPrivateKey(value)) {
    push("private-key", initializer);
    return;
  }
  const ruleId = classifyCredential(name, value);
  if (ruleId) push(ruleId, initializer);
}

function getChildProcessBindings(sourceFile) {
  const modules = new Set(["child_process"]);
  const functions = new Set();

  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      /^(?:node:)?child_process$/.test(statement.moduleSpecifier.text)
    ) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        modules.add(bindings.name.text);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          functions.add(element.name.text);
        }
      }
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          !declaration.initializer ||
          !ts.isCallExpression(declaration.initializer) ||
          !ts.isIdentifier(declaration.initializer.expression) ||
          declaration.initializer.expression.text !== "require" ||
          !declaration.initializer.arguments[0] ||
          !ts.isStringLiteralLike(declaration.initializer.arguments[0]) ||
          !/^(?:node:)?child_process$/.test(
            declaration.initializer.arguments[0].text,
          )
        ) {
          continue;
        }

        if (ts.isIdentifier(declaration.name)) {
          modules.add(declaration.name.text);
        } else if (ts.isObjectBindingPattern(declaration.name)) {
          for (const element of declaration.name.elements) {
            const imported = element.propertyName ?? element.name;
            if (ts.isIdentifier(imported) && ts.isIdentifier(element.name)) {
              functions.add(element.name.text);
            }
          }
        }
      }
    }
  }

  return { modules, functions };
}

function isChildProcessCall(call, bindings) {
  if (ts.isIdentifier(call.expression)) {
    return bindings.functions.has(call.expression.text);
  }
  const name = getPropertyName(call.expression);
  if (
    ![
      "exec",
      "execSync",
      "execFile",
      "execFileSync",
      "spawn",
      "spawnSync",
    ].includes(name)
  ) {
    return false;
  }
  if (!ts.isPropertyAccessExpression(call.expression)) return false;
  return (
    ts.isIdentifier(call.expression.expression) &&
    bindings.modules.has(call.expression.expression.text)
  );
}

function measureFunction(node, sourceFile) {
  let cyclomatic = 1;
  let cognitive = 0;
  let maximumNesting = 0;
  const nestingKinds = new Set([
    ts.SyntaxKind.IfStatement,
    ts.SyntaxKind.ForStatement,
    ts.SyntaxKind.ForInStatement,
    ts.SyntaxKind.ForOfStatement,
    ts.SyntaxKind.WhileStatement,
    ts.SyntaxKind.DoStatement,
    ts.SyntaxKind.SwitchStatement,
    ts.SyntaxKind.CatchClause,
    ts.SyntaxKind.ConditionalExpression,
  ]);
  const branchKinds = new Set([
    ...nestingKinds,
    ts.SyntaxKind.CaseClause,
    ts.SyntaxKind.DefaultClause,
  ]);

  function visit(candidate, nesting) {
    if (candidate !== node && ts.isFunctionLike(candidate)) return;
    if (branchKinds.has(candidate.kind)) {
      const isDefault = ts.isDefaultClause(candidate);
      if (!isDefault) cyclomatic++;
      if (
        candidate.kind !== ts.SyntaxKind.CaseClause &&
        candidate.kind !== ts.SyntaxKind.DefaultClause
      ) {
        cognitive += 1 + nesting;
      }
    }
    if (ts.isBinaryExpression(candidate)) {
      const operator = candidate.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        cyclomatic++;
        cognitive++;
      }
    }

    const nextNesting = nesting + (nestingKinds.has(candidate.kind) ? 1 : 0);
    maximumNesting = Math.max(maximumNesting, nextNesting);
    ts.forEachChild(candidate, (child) => visit(child, nextNesting));
  }

  if (node.body) visit(node.body, 0);
  const startLine = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  ).line;
  const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;

  return {
    cyclomatic,
    cognitive,
    maximumNesting,
    lineCount: endLine - startLine + 1,
    parameterCount: node.parameters.length,
  };
}

function collectVariableLifetimes(functionNode, sourceFile) {
  const declarations = [];
  const declarationNames = new Set();

  function collectDeclarations(node) {
    if (node !== functionNode && ts.isFunctionLike(node)) return;
    let kind;
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      kind = "parameter";
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ts.isVariableDeclarationList(node.parent)
    ) {
      kind =
        node.parent.flags & ts.NodeFlags.Const
          ? "const"
          : node.parent.flags & ts.NodeFlags.Let
            ? "let"
            : "var";
    }
    if (kind) {
      const name = node.name;
      const start = name.getStart(sourceFile);
      const entry = {
        name: name.text,
        kind,
        declarationOffset: start,
        lastUseOffset: name.end,
        referenceCount: 0,
      };
      declarations.push(entry);
      declarationNames.add(start);
    }
    ts.forEachChild(node, collectDeclarations);
  }

  function isNonReferenceIdentifier(node) {
    const parent = node.parent;
    const isBindingName =
      (ts.isVariableDeclaration(parent) && parent.name === node) ||
      (ts.isParameter(parent) && parent.name === node) ||
      (ts.isBindingElement(parent) && parent.name === node);
    if (
      declarationNames.has(node.getStart(sourceFile)) ||
      isBindingName ||
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isPropertyAssignment(parent) && parent.name === node) ||
      (ts.isMethodDeclaration(parent) && parent.name === node) ||
      (ts.isPropertyDeclaration(parent) && parent.name === node) ||
      (ts.isPropertySignature(parent) && parent.name === node) ||
      (ts.isMethodSignature(parent) && parent.name === node) ||
      (ts.isLabeledStatement(parent) && parent.label === node) ||
      ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) &&
        parent.label === node)
    ) {
      return true;
    }
    for (
      let ancestor = parent;
      ancestor && ancestor !== functionNode;
      ancestor = ancestor.parent
    ) {
      if (ts.isTypeNode(ancestor)) return true;
    }
    return false;
  }

  function collectReads(node) {
    if (
      ts.isIdentifier(node) &&
      !isNonReferenceIdentifier(node) &&
      declarations.length > 0
    ) {
      for (const declaration of declarations) {
        if (declaration.name === node.text) {
          declaration.referenceCount++;
          declaration.lastUseOffset = Math.max(
            declaration.lastUseOffset,
            node.getEnd(),
          );
        }
      }
    }
    ts.forEachChild(node, collectReads);
  }

  collectDeclarations(functionNode);
  if (functionNode.body) collectReads(functionNode.body);
  return declarations
    .map((declaration) => {
      const declarationLine =
        sourceFile.getLineAndCharacterOfPosition(declaration.declarationOffset)
          .line + 1;
      const lastUseLine =
        sourceFile.getLineAndCharacterOfPosition(declaration.lastUseOffset)
          .line + 1;
      return {
        ...declaration,
        declarationLine,
        lastUseLine,
        lifetimeLines: Math.max(1, lastUseLine - declarationLine + 1),
      };
    })
    .sort(
      (left, right) =>
        left.declarationOffset - right.declarationOffset ||
        compareText(left.name, right.name),
    );
}

function sourceLineCount(source) {
  if (source.length === 0) return 0;
  const lines = source.split(/\r\n|\r|\n/);
  if (/(?:\r\n|\r|\n)$/.test(source)) lines.pop();
  return lines.length;
}

function getMetricFunctionName(node, sourceFile) {
  if (node.name) return node.name.getText(sourceFile);
  const parent = node.parent;
  if (
    parent &&
    ts.isVariableDeclaration(parent) &&
    ts.isIdentifier(parent.name)
  ) {
    return parent.name.text;
  }
  if (parent && ts.isPropertyAssignment(parent)) {
    return parent.name.getText(sourceFile);
  }
  return "<anonymous>";
}

function isHalsteadOperator(node) {
  return (
    ts.isBinaryExpression(node) ||
    ts.isPrefixUnaryExpression(node) ||
    ts.isPostfixUnaryExpression(node) ||
    ts.isConditionalExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isIfStatement(node) ||
    ts.isSwitchStatement(node) ||
    ts.isCaseClause(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isTryStatement(node) ||
    ts.isThrowStatement(node) ||
    ts.isReturnStatement(node) ||
    ts.isAwaitExpression(node) ||
    ts.isYieldExpression(node)
  );
}

export function inspectSourceMetrics(source, filePath = "source.ts") {
  if (typeof source !== "string") {
    throw new TypeError("Source code must be a string.");
  }
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("A source file path is required.");
  }

  const sourceFile = parseSyntax(filePath, source, scriptKind(filePath));
  if (sourceFile.parseDiagnostics.length > 0) {
    const message = ts.flattenDiagnosticMessageText(
      sourceFile.parseDiagnostics[0].messageText,
      " ",
    );
    throw new Error(`Could not measure ${filePath}: ${message}`);
  }

  const functions = [];
  const functionNodes = new Map();
  const classes = [];
  const dependencies = new Set();
  const duplicateBodies = new Set();
  const duplicateCandidates = [];
  const printer = ts.createPrinter({ removeComments: true });
  const operatorKinds = new Set();
  const operandValues = new Set();
  let operatorCount = 0;
  let operandCount = 0;
  let duplicateFunctionCount = 0;
  let duplicateLines = 0;
  let cyclomaticComplexity = 0;
  let cognitiveComplexity = 0;
  let maximumNestingDepth = 0;

  function lineSpan(node) {
    const start = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    ).line;
    const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
    return {
      startLine: start + 1,
      endLine: end + 1,
      lineCount: end - start + 1,
    };
  }

  function visit(node) {
    if (ts.isFunctionLike(node) && node.body) {
      const span = lineSpan(node);
      const complexity = measureFunction(node, sourceFile);
      const functionMetrics = {
        name: getMetricFunctionName(node, sourceFile),
        ...span,
        variableLifetimes: collectVariableLifetimes(node, sourceFile),
        cyclomaticComplexity: complexity.cyclomatic,
        cognitiveComplexity: complexity.cognitive,
        maximumNestingDepth: complexity.maximumNesting,
        parameterCount: complexity.parameterCount,
        calls: [],
      };
      functions.push(functionMetrics);
      functionNodes.set(node, functionMetrics);
      cyclomaticComplexity += complexity.cyclomatic;
      cognitiveComplexity += complexity.cognitive;
      maximumNestingDepth = Math.max(
        maximumNestingDepth,
        complexity.maximumNesting,
      );

      if (ts.isBlock(node.body) && node.body.statements.length >= 4) {
        const body = printer.printNode(
          ts.EmitHint.Unspecified,
          node.body,
          sourceFile,
        );
        duplicateCandidates.push({
          signature: createHash("sha256").update(body).digest("hex"),
          lineCount: span.lineCount,
        });
        if (duplicateBodies.has(body)) {
          duplicateFunctionCount++;
          duplicateLines += lineSpan(node).lineCount;
        } else {
          duplicateBodies.add(body);
        }
      }
    }

    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const heritage = node.heritageClauses ?? [];
      const extendsTypes = heritage
        .filter((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
        .flatMap((clause) =>
          clause.types.map((type) => type.expression.getText(sourceFile)),
        );
      const implementsTypes = heritage
        .filter((clause) => clause.token === ts.SyntaxKind.ImplementsKeyword)
        .flatMap((clause) =>
          clause.types.map((type) => type.getText(sourceFile)),
        );
      classes.push({
        name: node.name?.text ?? "<anonymous>",
        ...lineSpan(node),
        extends: extendsTypes,
        implements: implementsTypes,
        methods: node.members
          .filter(
            (member) =>
              ts.isMethodDeclaration(member) ||
              ts.isConstructorDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member),
          )
          .map((member) => member.name?.getText(sourceFile) ?? "<anonymous>"),
      });
    }

    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      dependencies.add(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      dependencies.add(node.arguments[0].text);
    }

    if (isHalsteadOperator(node)) {
      const kind = ts.SyntaxKind[node.kind];
      operatorKinds.add(kind);
      operatorCount++;
    }
    if (
      ts.isIdentifier(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isNumericLiteral(node) ||
      ts.isBigIntLiteral(node) ||
      ts.isRegularExpressionLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    ) {
      const kind = ts.SyntaxKind[node.kind];
      const value =
        ts.isIdentifier(node) || ts.isStringLiteralLike(node)
          ? node.text
          : node.getText(sourceFile);
      operandValues.add(`${kind}:${value}`);
      operandCount++;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  for (const [functionNode, metrics] of functionNodes) {
    metrics.controlFlowGraph = buildControlFlowGraph(functionNode, sourceFile);
    const collectCalls = (node) => {
      if (node !== functionNode.body && ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node)) {
        let target = node.expression;
        while (ts.isParenthesizedExpression(target)) target = target.expression;
        let name;
        if (ts.isIdentifier(target)) {
          name = target.text;
        } else if (ts.isPropertyAccessExpression(target)) {
          name = target.getText(sourceFile);
        } else if (
          ts.isElementAccessExpression(target) &&
          target.argumentExpression &&
          (ts.isStringLiteralLike(target.argumentExpression) ||
            ts.isNumericLiteral(target.argumentExpression))
        ) {
          name = target.getText(sourceFile);
        } else {
          name = "<dynamic>";
        }
        metrics.calls.push({
          name,
          line:
            sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              .line + 1,
        });
      }
      ts.forEachChild(node, collectCalls);
    };
    if (functionNode.body) collectCalls(functionNode.body);
    metrics.calls.sort(
      (left, right) =>
        left.line - right.line || compareText(left.name, right.name),
    );
  }
  functions.sort(
    (left, right) =>
      left.startLine - right.startLine ||
      left.endLine - right.endLine ||
      compareText(left.name, right.name),
  );
  classes.sort(
    (left, right) =>
      left.startLine - right.startLine || compareText(left.name, right.name),
  );

  const lineCount = sourceLineCount(source);
  const vocabularySize = operatorKinds.size + operandValues.size;
  const halsteadVolume =
    operatorCount + operandCount === 0 || vocabularySize === 0
      ? 0
      : (operatorCount + operandCount) * Math.log2(vocabularySize);
  const maintainabilityIndex = Math.max(
    0,
    Math.min(
      100,
      (100 / 171) *
        (171 -
          5.2 * Math.log(Math.max(halsteadVolume, 1)) -
          0.23 * Math.max(cyclomaticComplexity, 1) -
          16.2 * Math.log(Math.max(lineCount, 1))),
    ),
  );

  return {
    lineCount,
    functionCount: functions.length,
    classCount: classes.length,
    dependencyCount: dependencies.size,
    dependencies: [...dependencies].sort(compareText),
    cyclomaticComplexity,
    cognitiveComplexity,
    maximumNestingDepth,
    functions,
    classes,
    duplication: {
      duplicateFunctionCount,
      duplicateLines,
      percentage:
        lineCount === 0 ? 0 : Math.min(100, (duplicateLines / lineCount) * 100),
      candidates: duplicateCandidates,
    },
    halstead: {
      operatorCount,
      distinctOperators: operatorKinds.size,
      operandCount,
      distinctOperands: operandValues.size,
      volume: halsteadVolume,
    },
    maintainabilityIndex: Number(maintainabilityIndex.toFixed(2)),
  };
}

function analyzeTree(
  sourceFile,
  root,
  checker,
  findings,
  program,
  probeBudget,
) {
  const push = (ruleId, node, message) => {
    findings.push(createFinding(sourceFile, root, ruleId, node, message));
  };
  validateJSDoc(sourceFile, push);
  const documentationTargets = publicDocumentationTargets(sourceFile, checker);
  const seenImports = new Map();
  const dependencies = new Set();
  const printer = ts.createPrinter({ removeComments: true });
  let fileComplexity = 0;
  const childProcessBindings = getChildProcessBindings(sourceFile);

  function isTypeOnlyImport(node) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    return Boolean(
      !clause.name &&
      clause.namedBindings &&
      ts.isNamedImports(clause.namedBindings) &&
      clause.namedBindings.elements.length > 0 &&
      clause.namedBindings.elements.every((element) => element.isTypeOnly),
    );
  }

  const relativeModulePaths = [];
  function collectModulePaths(node) {
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isExternalModuleReference(node)) {
      specifier = node.expression;
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      specifier = node.argument.literal;
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require" &&
          !(
            checker.getSymbolAtLocation(node.expression)?.declarations ?? []
          ).some(
            (declaration) => !declaration.getSourceFile().isDeclarationFile,
          ))
      )
        specifier = node.arguments[0];
    }
    if (
      specifier &&
      ts.isStringLiteralLike(specifier) &&
      isRelativeSpecifier(specifier.text)
    ) {
      const pathPart = specifier.text.split(/[?#]/, 1)[0];
      if (/\/(?:\.|\.\.|)\//u.test(pathPart)) {
        push(
          "import-path-normalization",
          specifier,
          "This relative path contains an interior dot or empty segment; verify that normalization preserves symlink and resolver behavior.",
        );
      }
      const extension = path.posix.extname(pathPart).toLowerCase();
      // Asset imports often require explicit extensions; only compare code paths.
      if (!extension || ANALYZABLE_EXTENSIONS.has(extension)) {
        relativeModulePaths.push({ specifier, extension });
      }
    }
    ts.forEachChild(node, collectModulePaths);
  }
  collectModulePaths(sourceFile);
  if (
    relativeModulePaths.some((entry) => entry.extension) &&
    relativeModulePaths.some((entry) => !entry.extension)
  ) {
    push(
      "relative-import-consistency",
      relativeModulePaths.find((entry) => !entry.extension).specifier,
      "This file mixes relative code imports with and without extensions; module-resolution settings may require that mix, so Cleanser does not rewrite paths.",
    );
  }
  const seenImportGroups = new Set();
  for (let index = 0; index < sourceFile.statements.length; index++) {
    const previous = sourceFile.statements[index - 1];
    const current = sourceFile.statements[index];
    if (!ts.isImportDeclaration(current)) {
      seenImportGroups.clear();
      continue;
    }
    if (!ts.isStringLiteralLike(current.moduleSpecifier)) {
      seenImportGroups.clear();
      continue;
    }
    const currentSpecifier = current.moduleSpecifier.text;
    const currentGroup = importGroup(currentSpecifier);
    if (
      previous &&
      ts.isImportDeclaration(previous) &&
      ts.isStringLiteralLike(previous.moduleSpecifier)
    ) {
      const previousSpecifier = previous.moduleSpecifier.text;
      if (
        isTypeOnlyImport(previous) &&
        isTypeOnlyImport(current) &&
        compareText(previousSpecifier, currentSpecifier) > 0
      ) {
        push(
          "import-order",
          current.moduleSpecifier,
          "Consecutive type-only imports are out of lexical order; no import is reordered automatically.",
        );
      }
      if (importGroup(previousSpecifier) !== currentGroup) {
        const between = sourceFile.text.slice(
          previous.end,
          current.getStart(sourceFile),
        );
        if (!importSeparatorHasBlankLine(between)) {
          push(
            "import-grouping",
            current.moduleSpecifier,
            "Add a blank line between these import groups while preserving their current evaluation order.",
          );
        } else if (seenImportGroups.has(currentGroup)) {
          push(
            "import-grouping",
            current.moduleSpecifier,
            "This import group is split across the import block; review ordering manually because reordering may change module execution.",
          );
        }
      }
    }
    seenImportGroups.add(currentGroup);
  }

  // Restrict inference to expressions whose primitive result does not depend
  // on contextual typing, overload resolution, or object coercion.
  function primitiveInitializerKind(expression, depth = 0) {
    if (depth > 32) return undefined;
    if (ts.isParenthesizedExpression(expression)) {
      return primitiveInitializerKind(expression.expression, depth + 1);
    }

    const primitiveKind = (value) => {
      const type = checker.getBaseTypeOfLiteralType(
        checker.getTypeAtLocation(value),
      );
      if (type.flags === ts.TypeFlags.Number)
        return ts.SyntaxKind.NumberKeyword;
      if (type.flags === ts.TypeFlags.String)
        return ts.SyntaxKind.StringKeyword;
      if (type.flags & ts.TypeFlags.Boolean)
        return ts.SyntaxKind.BooleanKeyword;
      if (type.flags === ts.TypeFlags.BigInt)
        return ts.SyntaxKind.BigIntKeyword;
      return undefined;
    };

    if (
      ts.isNumericLiteral(expression) ||
      ts.isStringLiteral(expression) ||
      ts.isNoSubstitutionTemplateLiteral(expression) ||
      ts.isBigIntLiteral(expression) ||
      expression.kind === ts.SyntaxKind.TrueKeyword ||
      expression.kind === ts.SyntaxKind.FalseKeyword
    ) {
      return primitiveKind(expression);
    }

    if (ts.isIdentifier(expression)) {
      const symbol = checker.getSymbolAtLocation(expression);
      if (
        !symbol?.declarations?.some(
          (declaration) =>
            ts.isParameter(declaration) ||
            ts.isVariableDeclaration(declaration),
        )
      )
        return undefined;
      return primitiveKind(expression);
    }

    if (ts.isPrefixUnaryExpression(expression)) {
      const operand = primitiveInitializerKind(expression.operand, depth + 1);
      if (expression.operator === ts.SyntaxKind.ExclamationToken && operand) {
        return ts.SyntaxKind.BooleanKeyword;
      }
      if (
        (expression.operator === ts.SyntaxKind.PlusToken ||
          expression.operator === ts.SyntaxKind.MinusToken) &&
        (operand === ts.SyntaxKind.NumberKeyword ||
          (operand === ts.SyntaxKind.BigIntKeyword &&
            expression.operator === ts.SyntaxKind.MinusToken))
      )
        return operand;
      return undefined;
    }

    if (ts.isTemplateExpression(expression)) {
      return expression.templateSpans.every(
        (span) =>
          primitiveInitializerKind(span.expression, depth + 1) !== undefined,
      )
        ? ts.SyntaxKind.StringKeyword
        : undefined;
    }

    if (ts.isBinaryExpression(expression)) {
      const left = primitiveInitializerKind(expression.left, depth + 1);
      const right = primitiveInitializerKind(expression.right, depth + 1);
      if (!left || !right) return undefined;
      const operator = expression.operatorToken.kind;
      if (operator === ts.SyntaxKind.PlusToken) {
        if (
          left === ts.SyntaxKind.StringKeyword ||
          right === ts.SyntaxKind.StringKeyword
        )
          return ts.SyntaxKind.StringKeyword;
        if (
          left === right &&
          (left === ts.SyntaxKind.NumberKeyword ||
            left === ts.SyntaxKind.BigIntKeyword)
        )
          return left;
      }
      if (
        [ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken].includes(
          operator,
        ) &&
        left === right &&
        (left === ts.SyntaxKind.NumberKeyword ||
          left === ts.SyntaxKind.BigIntKeyword)
      )
        return left;
    }
    return undefined;
  }

  function hasRedundantPrimitiveAnnotation(node) {
    if (
      !ts.isVariableDeclaration(node) ||
      !node.type ||
      !node.initializer ||
      !ts.isIdentifier(node.name) ||
      !ts.isVariableDeclarationList(node.parent) ||
      !REDUNDANT_PRIMITIVE_TYPES.has(node.type.kind)
    )
      return false;

    if (primitiveInitializerKind(node.initializer) !== node.type.kind)
      return false;
    if ((node.parent.flags & ts.NodeFlags.Const) !== 0) {
      // Removing a const annotation can narrow the public or local type to a
      // literal. Only report when the initializer already has the same type.
      return (
        checker.getTypeAtLocation(node.initializer) ===
        checker.getTypeFromTypeNode(node.type)
      );
    }
    return true;
  }

  let structuralProbes = 0;
  let reportedProbeLimit = false;
  function hasRedundantStructuralAnnotation(node) {
    if (!node.type || /\.[cm]?jsx?$/i.test(sourceFile.fileName)) return false;

    let statement;
    let values;
    let removeStart;
    let kind;
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isIdentifier(node.name) &&
      !node.exclamationToken &&
      (ts.isTypeReferenceNode(node.type) ||
        ts.isTypeLiteralNode(node.type) ||
        ts.isArrayTypeNode(node.type) ||
        ts.isTupleTypeNode(node.type) ||
        ts.isLiteralTypeNode(node.type) ||
        ts.isUnionTypeNode(node.type) ||
        (ts.isTypeOperatorNode(node.type) &&
          node.type.operator === ts.SyntaxKind.ReadonlyKeyword)) &&
      ts.isVariableDeclarationList(node.parent) &&
      ts.isVariableStatement(node.parent.parent) &&
      node.parent.declarations.length === 1
    ) {
      statement = node.parent.parent;
      values = [node.initializer];
      removeStart = node.name.end;
      kind = "variable";
    } else if (
      ts.isPropertyDeclaration(node) &&
      node.initializer &&
      ts.isIdentifier(node.name) &&
      !node.questionToken &&
      !node.exclamationToken &&
      ts.isClassDeclaration(node.parent) &&
      node.parent.name &&
      !node.parent.typeParameters
    ) {
      statement = node.parent;
      values = [node.initializer];
      removeStart = node.name.end;
      kind = "property";
    } else if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      node.body &&
      !node.typeParameters &&
      !node.asteriskToken &&
      !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async)
    ) {
      statement = node;
      values = [];
      function collectReturns(current) {
        if (
          current !== node.body &&
          (ts.isFunctionLike(current) || ts.isClassLike(current))
        )
          return;
        if (ts.isReturnStatement(current)) {
          if (!current.expression) values.push(undefined);
          else values.push(current.expression);
          return;
        }
        ts.forEachChild(current, collectReturns);
      }
      collectReturns(node.body);
      if (!values.length || values.some((value) => !value)) return false;
      removeStart = node.type.pos - 1;
      kind = "return";
    } else if (
      ts.isParameter(node) &&
      node.initializer &&
      ts.isIdentifier(node.name) &&
      !node.questionToken &&
      !node.dotDotDotToken &&
      ts.isFunctionDeclaration(node.parent) &&
      node.parent.name &&
      node.parent.body &&
      !node.parent.typeParameters
    ) {
      statement = node.parent;
      values = [node.initializer];
      removeStart = node.name.end;
      kind = "parameter";
    } else return false;

    if (kind === "return" || kind === "parameter") {
      const symbol = checker.getSymbolAtLocation(statement.name);
      if (
        !symbol ||
        (symbol.declarations ?? []).filter(ts.isFunctionDeclaration).length !==
          1
      )
        return false;
    }
    if (
      ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Ambient ||
      sourceFile.text[node.type.pos - 1] !== ":" ||
      removeStart > node.type.pos - 1 ||
      hasCommentTrivia(sourceFile, removeStart, node.type.end)
    )
      return false;

    // Avoid contextual callbacks, spreads, computed keys and other expressions
    // whose inference can depend on the annotation.
    function simpleValue(value, depth = 0) {
      if (depth > 8) return false;
      if (ts.isParenthesizedExpression(value))
        return simpleValue(value.expression, depth + 1);
      if (
        ts.isAsExpression(value) &&
        value.type.getText(sourceFile) === "const"
      )
        return simpleValue(value.expression, depth + 1);
      if (ts.isArrayLiteralExpression(value)) {
        return value.elements.every(
          (element) =>
            !ts.isSpreadElement(element) &&
            !ts.isOmittedExpression(element) &&
            simpleValue(element, depth + 1),
        );
      }
      if (ts.isObjectLiteralExpression(value)) {
        return value.properties.every((property) => {
          if (ts.isShorthandPropertyAssignment(property))
            return (
              !property.objectAssignmentInitializer &&
              simpleValue(property.name, depth + 1)
            );
          return (
            ts.isPropertyAssignment(property) &&
            !ts.isComputedPropertyName(property.name) &&
            property.name.text !== "__proto__" &&
            simpleValue(property.initializer, depth + 1)
          );
        });
      }
      return (
        primitiveInitializerKind(value) !== undefined ||
        value.kind === ts.SyntaxKind.NullKeyword
      );
    }
    if (!values.every((value) => simpleValue(value))) return false;
    if (
      sourceFile.text.length > 65536 ||
      structuralProbes >= 8 ||
      probeBudget.remaining <= 0
    ) {
      if (!reportedProbeLimit) {
        reportedProbeLimit = true;
        push(
          "analysis-limit",
          node.type,
          "Type annotation inference probes reached their resource limit; remaining structural annotations in this file were not checked.",
        );
      }
      return false;
    }
    const start = statement.getStart(sourceFile);
    if (
      program
        .getSemanticDiagnostics(sourceFile)
        .some(
          (diagnostic) =>
            diagnostic.start !== undefined &&
            diagnostic.start >= start &&
            diagnostic.start < statement.end,
        )
    )
      return false;

    let alias = "__cleanserTypeProbe" + node.pos;
    while (sourceFile.text.includes(alias)) alias += "_";
    const original = sourceFile.text;
    const annotation = node.type.getText(sourceFile);
    const replacement =
      original.slice(0, removeStart) +
      original.slice(node.type.end, statement.end) +
      "\ntype " +
      alias +
      " = " +
      annotation +
      ";\n" +
      original.slice(statement.end);
    structuralProbes++;
    probeBudget.remaining--;
    const options = { ...program.getCompilerOptions(), strictNullChecks: true };
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    const absolute = path.resolve(sourceFile.fileName);
    const library = absolute + ".__cleanser_probe_lib__.d.ts";
    host.getSourceFile = (name, version, onError, fresh) => {
      const resolved = path.resolve(name);
      if (resolved === library)
        return ts.createSourceFile(
          name,
          "interface Array<T> { length: number; [n: number]: T } " +
            "interface ReadonlyArray<T> { readonly length: number; readonly [n: number]: T }",
          version,
          true,
          ts.ScriptKind.T,
        );
      if (resolved === absolute)
        return ts.createSourceFile(
          name,
          replacement,
          version,
          true,
          scriptKind(name),
        );
      return (
        program.getSourceFile(name) ||
        getSourceFile(name, version, onError, fresh)
      );
    };
    const probe = ts.createProgram({
      rootNames: [...program.getRootFileNames(), library],
      options,
      host,
      oldProgram: program,
    });
    const tree = probe.getSourceFile(sourceFile.fileName);
    if (!tree || probe.getSyntacticDiagnostics(tree).length) return false;
    let binding;
    let aliasNode;
    function locate(current) {
      if (
        current.kind === node.kind &&
        current.getStart(tree) === node.getStart(sourceFile)
      )
        binding = current;
      if (ts.isTypeAliasDeclaration(current) && current.name.text === alias)
        aliasNode = current;
      ts.forEachChild(current, locate);
    }
    locate(tree);
    if (!binding || !aliasNode) return false;
    if (
      probe
        .getSemanticDiagnostics(tree)
        .some(
          (diagnostic) =>
            diagnostic.start !== undefined &&
            ((diagnostic.start >= binding.getStart(tree) &&
              diagnostic.start < binding.end) ||
              (diagnostic.start >= aliasNode.getStart(tree) &&
                diagnostic.start < aliasNode.end)),
        )
    )
      return false;
    const probeChecker = probe.getTypeChecker();
    const declared = probeChecker.getTypeFromTypeNode(aliasNode.type);
    const signature =
      kind === "return"
        ? probeChecker.getSignatureFromDeclaration(binding)
        : undefined;
    if (kind === "return" && !signature) return false;
    const inferred =
      kind === "return"
        ? probeChecker.getReturnTypeOfSignature(signature)
        : probeChecker.getTypeAtLocation(binding.name);
    if (
      !probeChecker.isTypeAssignableTo(declared, inferred) ||
      !probeChecker.isTypeAssignableTo(inferred, declared)
    )
      return false;

    // Mutual assignability alone misses readonly and optional property changes.
    function fingerprint(type, depth = 0, seen = new Set()) {
      if (depth > 8 || seen.has(type)) return undefined;
      const flags = type.flags;
      if (
        flags &
        (ts.TypeFlags.Any |
          ts.TypeFlags.Unknown |
          ts.TypeFlags.TypeParameter |
          ts.TypeFlags.Conditional |
          ts.TypeFlags.IndexedAccess |
          ts.TypeFlags.Never)
      )
        return undefined;
      if (type.isUnion()) {
        const parts = type.types.map((part) =>
          fingerprint(part, depth + 1, seen),
        );
        return parts.every((part) => part !== undefined)
          ? JSON.stringify(["union", ...parts.sort()])
          : undefined;
      }
      if (!(flags & ts.TypeFlags.Object)) {
        if (
          flags &
          (ts.TypeFlags.StringLike |
            ts.TypeFlags.NumberLike |
            ts.TypeFlags.BigIntLike |
            ts.TypeFlags.BooleanLike |
            ts.TypeFlags.Null |
            ts.TypeFlags.Undefined)
        )
          return JSON.stringify([flags, probeChecker.typeToString(type)]);
        return undefined;
      }
      if (probeChecker.isArrayType(type)) {
        const element = probeChecker.getTypeArguments(type)[0];
        const shape =
          element && fingerprint(element, depth + 1, new Set(seen).add(type));
        if (shape === undefined) return undefined;
        const readonly = type.target?.symbol?.getName() === "ReadonlyArray";
        return JSON.stringify(["array", readonly, shape]);
      }
      if (probeChecker.isTupleType(type)) {
        const elements = probeChecker
          .getTypeArguments(type)
          .map((element) =>
            fingerprint(element, depth + 1, new Set(seen).add(type)),
          );
        if (elements.some((element) => element === undefined)) return undefined;
        return JSON.stringify([
          "tuple",
          Boolean(type.target.readonly),
          type.target.elementFlags,
          elements,
        ]);
      }
      if (
        type.objectFlags & ts.ObjectFlags.Mapped ||
        probeChecker.getSignaturesOfType(type, ts.SignatureKind.Call).length ||
        probeChecker.getSignaturesOfType(type, ts.SignatureKind.Construct)
          .length ||
        probeChecker.getIndexInfosOfType(type).length
      )
        return undefined;
      const next = new Set(seen).add(type);
      const properties = [];
      for (const property of probeChecker.getPropertiesOfType(type)) {
        const declarations = property.declarations ?? [];
        if (
          !declarations.length ||
          declarations.some(
            (declaration) =>
              !ts.isPropertySignature(declaration) &&
              !ts.isPropertyAssignment(declaration) &&
              !ts.isShorthandPropertyAssignment(declaration),
          )
        )
          return undefined;
        const readonly = declarations.some((declaration) =>
          Boolean(
            ts.getCombinedModifierFlags(declaration) &
            ts.ModifierFlags.Readonly,
          ),
        );
        const value = fingerprint(
          probeChecker.getTypeOfSymbolAtLocation(property, binding),
          depth + 1,
          next,
        );
        if (value === undefined) return undefined;
        properties.push([
          property.getName(),
          Boolean(property.flags & ts.SymbolFlags.Optional),
          readonly,
          value,
        ]);
      }
      properties.sort((a, b) => a[0].localeCompare(b[0], "en"));
      return JSON.stringify(["object", properties]);
    }
    const originalShape = fingerprint(declared);
    return (
      originalShape !== undefined && originalShape === fingerprint(inferred)
    );
  }

  // A local binding cannot change between these two reads: no call,
  // property access or assignment is evaluated between them.
  function stableBooleanCondition(expression) {
    function unwrap(value) {
      while (ts.isParenthesizedExpression(value)) value = value.expression;
      return value;
    }
    const binary = unwrap(expression);
    if (
      !ts.isBinaryExpression(binary) ||
      ![
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
      ].includes(binary.operatorToken.kind)
    )
      return undefined;
    const left = unwrap(binary.left);
    const right = unwrap(binary.right);
    const negated = (value) =>
      ts.isPrefixUnaryExpression(value) &&
      value.operator === ts.SyntaxKind.ExclamationToken
        ? unwrap(value.operand)
        : undefined;
    const a = negated(left) ?? left;
    const b = negated(right) ?? right;
    if (
      Boolean(negated(left)) === Boolean(negated(right)) ||
      !ts.isIdentifier(a) ||
      !ts.isIdentifier(b)
    )
      return undefined;
    const symbol = stableLocalSymbol(a);
    if (!symbol || symbol !== stableLocalSymbol(b)) return undefined;
    const functionLocal = (symbol.declarations ?? []).some((declaration) => {
      for (let parent = declaration.parent; parent; parent = parent.parent) {
        if (ts.isFunctionLike(parent)) return true;
        if (ts.isSourceFile(parent)) break;
      }
      return false;
    });
    if (!functionLocal) return undefined;
    return binary.operatorToken.kind === ts.SyntaxKind.BarBarToken;
  }

  function stableLocalSymbol(node) {
    if (!ts.isIdentifier(node)) return undefined;
    const symbol = checker.getSymbolAtLocation(node);
    if (!symbol) return undefined;
    return (symbol.declarations ?? []).some(
      (declaration) =>
        ts.isParameter(declaration) ||
        (ts.isVariableDeclaration(declaration) &&
          ts.isIdentifier(declaration.name)),
    )
      ? symbol
      : undefined;
  }

  function expressionSymbol(node) {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return stableLocalSymbol(node);
  }

  function isUndefinedValue(node) {
    const type = checker.getTypeAtLocation(node);
    const types = type.isUnion() ? type.types : [type];
    return (
      types.length > 0 &&
      types.every((part) => part.flags === ts.TypeFlags.Undefined)
    );
  }

  function isPrimitiveTemplateValue(node) {
    const type = checker.getTypeAtLocation(node);
    const types = type.isUnion() ? type.types : [type];
    const primitiveFlags =
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.BigIntLike |
      ts.TypeFlags.Null |
      ts.TypeFlags.Undefined;
    return (
      types.length > 0 &&
      types.every(
        (part) =>
          (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0 &&
          (part.flags & primitiveFlags) !== 0,
      )
    );
  }

  function isSafeStringConcatenation(node) {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
      (checker.getTypeAtLocation(node).flags & ts.TypeFlags.StringLike) === 0
    ) {
      return false;
    }
    const operands = [];
    let containsString = false;
    const collectOperands = (candidate) => {
      if (
        ts.isBinaryExpression(candidate) &&
        candidate.operatorToken.kind === ts.SyntaxKind.PlusToken &&
        !ts.isParenthesizedExpression(candidate.parent)
      ) {
        collectOperands(candidate.left);
        collectOperands(candidate.right);
      } else {
        operands.push(candidate);
        const type = checker.getTypeAtLocation(candidate);
        if ((type.flags & ts.TypeFlags.StringLike) !== 0) containsString = true;
      }
    };
    collectOperands(node);
    return containsString && operands.every(isPrimitiveTemplateValue);
  }

  function isTemplateSuggestionRoot(node) {
    let parent = node.parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    return !(
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.PlusToken
    );
  }

  function visit(node) {
    analyzeDocumentation(node, push, documentationTargets);

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "map" &&
      node.arguments.length === 1
    ) {
      const callback = node.arguments[0];
      const parameters =
        ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)
          ? callback.parameters
          : [];
      const body =
        ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)
          ? callback.body
          : undefined;
      const returnExpression =
        body &&
        ts.isBlock(body) &&
        body.statements.length === 1 &&
        ts.isReturnStatement(body.statements[0])
          ? body.statements[0].expression
          : body && !ts.isBlock(body)
            ? body
            : undefined;
      const receiverType = checker.getTypeAtLocation(
        node.expression.expression,
      );
      const receiverTypes = receiverType.isUnion()
        ? receiverType.types
        : [receiverType];
      let receiver = node.expression.expression;
      while (ts.isParenthesizedExpression(receiver)) {
        receiver = receiver.expression;
      }
      const isArray =
        ts.isArrayLiteralExpression(receiver) ||
        receiverTypes.every(
          (type) =>
            (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0 &&
            checker.getIndexTypeOfType(type, ts.IndexKind.Number) !== undefined,
        );
      if (
        isArray &&
        parameters.length === 1 &&
        ts.isIdentifier(parameters[0].name) &&
        returnExpression &&
        ts.isIdentifier(returnExpression) &&
        checker.getSymbolAtLocation(parameters[0].name) ===
          checker.getSymbolAtLocation(returnExpression)
      ) {
        push(
          "redundant-array-operation",
          node,
          "This map callback returns each array value unchanged; map still creates a shallow copy, so review whether that allocation is intentional.",
        );
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "filter" &&
      node.arguments.length === 1
    ) {
      const callback = node.arguments[0];
      const receiver = node.expression.expression;
      const arrayType = isDeclaredArray(receiver, checker);
      if (
        arrayType &&
        ts.isArrowFunction(callback) &&
        callback.parameters.length === 0 &&
        !ts.isBlock(callback.body) &&
        [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(
          callback.body.kind,
        )
      ) {
        push(
          "redundant-array-operation",
          node,
          "This filter uses a constant predicate; review array allocation, sparse elements and getter behavior before changing it.",
        );
      }
    }

    if (hasRedundantStructuralAnnotation(node)) {
      push(
        "redundant-type-annotation",
        node.type,
        "This annotation matches the independently inferred type; review whether the explicit contract is intentional.",
      );
    }
    if (hasRedundantPrimitiveAnnotation(node)) {
      push(
        "redundant-type-annotation",
        node.type,
        "This primitive annotation matches the type inferred from its initializer.",
      );
    }
    if (
      hasRedundantAtomicParentheses(node) ||
      removableGroupedParentheses(node, sourceFile)
    ) {
      push(
        "redundant-parentheses",
        node,
        "These parentheses can be removed without changing the parsed expression.",
      );
    }

    if (
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      const sourceType = checker.getTypeAtLocation(node.expression);
      const assertedType = checker.getTypeAtLocation(node);
      const sourceTypeName = checker.typeToString(
        sourceType,
        node,
        ts.TypeFormatFlags.NoTruncation,
      );
      if (
        sourceType === assertedType &&
        !hasUncertainNullableAnnotation(node.expression, checker) &&
        (!ts.isNonNullExpression(node) ||
          provenNonNullAssertion(node, checker)) &&
        !(
          ts.isAsExpression(node) &&
          node.type.kind === ts.SyntaxKind.TypeReference &&
          node.type.getText(sourceFile) === "const"
        ) &&
        !(sourceType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
      ) {
        push(
          "unnecessary-type-assertion",
          node,
          `The assertion leaves the expression type as ${sourceTypeName}.`,
        );
      }
    }

    if (
      numericMathValue(node) !== undefined &&
      numericMathValue(node.parent) === undefined
    ) {
      push(
        "simplify-math-expression",
        node,
        "This numeric expression can be evaluated without changing its value.",
      );
    }

    if (isConstantExpressionNode(node)) {
      const value = evaluateConstant(node);
      const parent = node.parent;
      if (
        value !== undefined &&
        !(
          isConstantExpressionNode(parent) &&
          evaluateConstant(parent) !== undefined
        )
      ) {
        const valueText =
          typeof value === "string" ? JSON.stringify(value) : String(value);
        push(
          "constant-expression",
          node,
          `This expression always evaluates to ${valueText}.`,
        );
      }
    }

    if (ts.isIfStatement(node)) {
      const parent = node.parent;
      let child = node;
      let ancestor = parent;
      while (
        ts.isIfStatement(ancestor) &&
        ancestor.elseStatement === child &&
        sameStableCondition(ancestor.expression, ancestor.expression, checker)
      ) {
        if (
          sameStableCondition(node.expression, ancestor.expression, checker)
        ) {
          push(
            "repeated-branch-condition",
            node.expression,
            "This condition repeats an earlier side-effect-free check in the same chain.",
          );
          break;
        }
        child = ancestor;
        ancestor = ancestor.parent;
      }
      if (
        ts.isBlock(parent) &&
        parent.statements[0] === node &&
        ts.isIfStatement(parent.parent) &&
        parent.parent.thenStatement === parent &&
        sameStableCondition(node.expression, parent.parent.expression, checker)
      ) {
        push(
          "repeated-branch-condition",
          node.expression,
          "The enclosing branch already established this condition.",
        );
      }
    }

    if (ts.isReturnStatement(node) && isUnnecessaryReturnAwait(node)) {
      push(
        "unnecessary-return-await",
        node.expression,
        "Consider removing await after checking stack traces and surrounding async behavior.",
      );
    }

    if (isSafeStringConcatenation(node) && isTemplateSuggestionRoot(node)) {
      push(
        "prefer-template-literal",
        node,
        "This string concatenation uses only primitive values and can be written as a template literal; Cleanser does not rewrite it automatically.",
      );
    }

    if (ts.isConditionalExpression(node)) {
      const comparison = nullishComparison(node.condition, checker);
      if (comparison) {
        const retainedValue = comparison.checksForNullish
          ? node.whenFalse
          : node.whenTrue;
        const fallback = comparison.checksForNullish
          ? node.whenTrue
          : node.whenFalse;
        if (expressionSymbol(retainedValue) === comparison.symbol) {
          push(
            "prefer-nullish-coalescing",
            node,
            "This local nullish check can use the ?? operator without changing falsy-value behavior; no source is rewritten automatically.",
          );
        } else if (
          (ts.isPropertyAccessExpression(retainedValue) ||
            ts.isElementAccessExpression(retainedValue)) &&
          expressionSymbol(retainedValue.expression) === comparison.symbol &&
          !retainedValue.questionDotToken &&
          isUndefinedValue(fallback)
        ) {
          push(
            "prefer-optional-chain",
            node,
            "This local nullish guard and property access can use optional chaining; no source is rewritten automatically.",
          );
        }
      }
    }

    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      dependencies.add(node.moduleSpecifier.text);
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      addCredentialFindings(
        node.name.text,
        node.initializer,
        (ruleId, target) => push(ruleId, target),
      );
    }

    if (ts.isPropertyAssignment(node)) {
      const name = getPropertyName(node.name);
      if (name) {
        addCredentialFindings(name, node.initializer, (ruleId, target) =>
          push(ruleId, target),
        );
      }
      if (shorthandIdentifier(node)) {
        push(
          "object-shorthand",
          node,
          "The property key and value use the same identifier and can use object shorthand; no source is rewritten automatically.",
        );
      }
      if (name === "dangerouslySetInnerHTML") {
        push("xss-risk", node.name);
      }
    }

    const spreadKind = emptySpreadKind(node);
    let enclosingObjectSpread;
    if (spreadKind && ts.isObjectLiteralExpression(node.parent)) {
      let outer = node.parent.parent;
      while (ts.isParenthesizedExpression(outer)) outer = outer.parent;
      enclosingObjectSpread = emptySpreadKind(outer);
    }
    if (spreadKind && enclosingObjectSpread !== "object") {
      push(
        "empty-spread",
        node,
        spreadKind === "iterator"
          ? "This spread has no literal entries; review because an overridden iterator may yield values or have side effects."
          : "This object spread copies no own enumerable properties.",
      );
    }

    if (
      ts.isJsxAttribute(node) &&
      node.name.text === "dangerouslySetInnerHTML"
    ) {
      push("xss-risk", node.name);
    }

    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      ["innerHTML", "outerHTML"].includes(node.left.name.text)
    ) {
      push("xss-risk", node.left.name);
    }

    if (
      ts.isRegularExpressionLiteral(node) &&
      hasNestedRegexQuantifier(node.text)
    ) {
      push("regex-dos-risk", node);
    }

    if (
      ts.isStringLiteralLike(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      const value = node.text;
      if (isProviderToken(value)) push("hardcoded-api-key", node);
      if (containsPrivateKey(value)) {
        push("private-key", node);
      }
      if (
        /^(?:javascript:|data:text\/html)/i.test(value.trim()) ||
        /^https?:\/\/[^/\s]+:[^@/\s]+@/i.test(value.trim())
      ) {
        push("suspicious-url", node);
      }
      if (
        /^http:\/\//i.test(value.trim()) &&
        !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
          value.trim(),
        )
      ) {
        push("insecure-http", node);
      }
    }

    if (
      ts.isImportDeclaration(node) &&
      node.importClause &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      dependencies.add(specifier);
      const firstImport = seenImports.get(specifier);
      if (firstImport) {
        push(
          "duplicate-import",
          node.moduleSpecifier,
          `"${specifier}" is already imported at line ${firstImport}.`,
        );
      } else {
        seenImports.set(
          specifier,
          sourceFile.getLineAndCharacterOfPosition(
            node.moduleSpecifier.getStart(sourceFile),
          ).line + 1,
        );
      }
    }

    if (
      ts.isFunctionLike(node) &&
      node.body &&
      ts.isBlock(node.body) &&
      node.body.statements.length === 0
    ) {
      push("empty-function", node.body);
    }

    if (ts.isFunctionLike(node) && node.body) {
      const metrics = measureFunction(node, sourceFile);
      fileComplexity += metrics.cyclomatic;
      const functionNode = node.name ?? node;
      if (metrics.cyclomatic > 10) {
        push(
          "high-cyclomatic-complexity",
          functionNode,
          `Function cyclomatic complexity is ${metrics.cyclomatic}; the threshold is 10.`,
        );
      }
      if (metrics.cognitive > 15) {
        push(
          "high-cognitive-complexity",
          functionNode,
          `Function cognitive complexity is ${metrics.cognitive}; the threshold is 15.`,
        );
      }
      if (metrics.lineCount > 50) {
        push(
          "long-function",
          functionNode,
          `Function spans ${metrics.lineCount} source lines; the threshold is 50.`,
        );
      }
      if (metrics.maximumNesting > 4) {
        push(
          "deep-nesting",
          functionNode,
          `Function control flow nests ${metrics.maximumNesting} levels; the threshold is 4.`,
        );
      }
      if (metrics.parameterCount > 5) {
        push(
          "too-many-parameters",
          functionNode,
          `Function declares ${metrics.parameterCount} parameters; the threshold is 5.`,
        );
      }
    }

    if (
      (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
      sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line -
        sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
          .line +
        1 >
        100
    ) {
      push("large-class", node.name ?? node);
    }

    if (ts.isCallExpression(node)) {
      const calleeName = getPropertyName(node.expression);
      const receiver = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.expression.getText(sourceFile)
        : "";

      if (
        calleeName === "require" &&
        ts.isIdentifier(node.expression) &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        dependencies.add(node.arguments[0].text);
      }

      if (calleeName === "eval" && ts.isIdentifier(node.expression)) {
        push("unsafe-eval", node.expression);
      }
      if (
        calleeName === "Function" &&
        (ts.isIdentifier(node.expression) || receiver === "globalThis")
      ) {
        push("unsafe-dynamic-code", node.expression);
      }
      if (calleeName === "random" && receiver === "Math") {
        push("insecure-random", node.expression);
      }
      if (
        ["createHash", "createHmac"].includes(calleeName) &&
        node.arguments[0] &&
        ["md5", "sha1"].includes(
          getStringValue(node.arguments[0])?.toLowerCase(),
        )
      ) {
        push("weak-cryptography", node.arguments[0]);
      }
      if (
        ["query", "execute", "raw"].includes(calleeName) &&
        node.arguments[0] &&
        hasDynamicValue(node.arguments[0])
      ) {
        push("sql-injection-risk", node.arguments[0]);
      }
      if (
        calleeName === "insertAdjacentHTML" &&
        receiver.length > 0 &&
        node.arguments[1] &&
        hasDynamicValue(node.arguments[1])
      ) {
        push("xss-risk", node.arguments[1]);
      }
      if (
        ["write", "writeln"].includes(calleeName) &&
        ["document", "window.document", "globalThis.document"].includes(
          receiver,
        ) &&
        node.arguments[0] &&
        hasDynamicValue(node.arguments[0])
      ) {
        push("xss-risk", node.arguments[0]);
      }
      if (
        isChildProcessCall(node, childProcessBindings) &&
        (hasShellEnabledOptions(node) ||
          (node.arguments[0] && hasDynamicValue(node.arguments[0])))
      ) {
        push("dangerous-shell-command", node);
      }
      if (
        ["join", "resolve"].includes(calleeName) &&
        (receiver === "path" || receiver === "path.posix") &&
        node.arguments.length > 1 &&
        node.arguments.slice(1).some(hasUserNamedInput)
      ) {
        push("path-traversal-risk", node);
      }
      if (
        [
          "deserialize",
          "unserialize",
          "runInContext",
          "runInNewContext",
          "runInThisContext",
        ].includes(calleeName)
      ) {
        push("unsafe-deserialization", node.expression);
      }
      if (
        ["chmod", "writeFile", "mkdir", "open"].includes(calleeName) &&
        ((getPermissionMode(node) ?? 0) & 0o007) !== 0
      ) {
        push("insecure-file-permissions", node);
      }
    }

    if (
      ts.isNewExpression(node) &&
      getPropertyName(node.expression) === "Function"
    ) {
      push("unsafe-dynamic-code", node.expression);
    }

    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      push("empty-catch", node.block);
    }

    if (
      ts.isBlock(node) &&
      node.statements.length === 0 &&
      !isFunctionBody(node) &&
      !ts.isCatchClause(node.parent)
    ) {
      push("empty-block", node);
    }

    if (
      ts.isIfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isConditionalExpression(node) ||
      (ts.isForStatement(node) && node.condition !== undefined)
    ) {
      const condition =
        ts.isForStatement(node) || ts.isConditionalExpression(node)
          ? node.condition
          : node.expression;
      const stableResult = condition
        ? stableBooleanCondition(condition)
        : undefined;
      if (stableResult !== undefined) {
        push(
          "constant-condition",
          condition,
          `This condition is always ${stableResult} in a boolean context.`,
        );
      }
      if (condition && evaluateConstant(condition) !== undefined) {
        push(
          "constant-condition",
          condition,
          `This condition is always ${Boolean(evaluateConstant(condition)) ? "true" : "false"}.`,
        );
      }
    }

    if (
      ts.isIfStatement(node) &&
      node.elseStatement &&
      isTerminatingStatement(node.thenStatement)
    ) {
      push("unnecessary-else", node.elseStatement);
    }

    if (isRedundantExpressionStatement(node)) {
      push(
        "redundant-expression",
        node.expression,
        insideFunction(node)
          ? undefined
          : "This expression has no evaluation side effects; review before removing because script completion values can be observable.",
      );
    }

    if (isFinalBareReturn(node)) {
      push("redundant-return", node);
    }

    if (repeatedLogicalOperand(node, checker)) {
      push(
        "redundant-boolean-expression",
        node,
        "The same side-effect-free operand is evaluated twice.",
      );
    }

    if (
      booleanSimplification(node, sourceFile, "redundant-ternary") !== undefined
    ) {
      push("redundant-ternary", node);
    }
    if (
      booleanSimplification(
        node,
        sourceFile,
        "redundant-boolean-expression",
      ) !== undefined
    ) {
      push("redundant-boolean-expression", node);
    }

    if (
      ts.isVariableDeclarationList(node) &&
      !(node.flags & ts.NodeFlags.Const)
    ) {
      const isVar = !(node.flags & ts.NodeFlags.Let);
      const isForInitializer =
        ts.isForStatement(node.parent) ||
        ts.isForInStatement(node.parent) ||
        ts.isForOfStatement(node.parent);
      if (!isVar && isForInitializer) {
        ts.forEachChild(node, visit);
        return;
      }
      for (const declaration of node.declarations) {
        if (
          (!declaration.initializer && !isVar) ||
          !ts.isIdentifier(declaration.name)
        ) {
          continue;
        }
        const symbol = checker.getSymbolAtLocation(declaration.name);
        if (!symbol) continue;
        if (isVar && (symbol.declarations?.length ?? 0) > 1) continue;
        let reassigned = false;
        const findWrites = (candidate) => {
          if (isAssignmentTo(candidate, symbol, checker)) reassigned = true;
          if (!reassigned) ts.forEachChild(candidate, findWrites);
        };
        findWrites(sourceFile);
        if (isVar) {
          if (reassigned || !declaration.initializer) {
            push("prefer-let", declaration.name);
          } else {
            push("prefer-const", declaration.name);
          }
        } else if (!reassigned) {
          push("prefer-const", declaration.name);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  if (dependencies.size > 20) {
    push(
      "too-many-dependencies",
      sourceFile,
      `File depends on ${dependencies.size} distinct modules; the threshold is 20.`,
    );
  }
  if (fileComplexity > 100) {
    push(
      "high-file-complexity",
      sourceFile,
      `File cyclomatic complexity totals ${fileComplexity}; the threshold is 100.`,
    );
  }
}

function hasCommonJsSyntax(sourceFile) {
  let found = false;
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    ) {
      found = true;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ((node.expression.text === "module" && node.name.text === "exports") ||
        node.expression.text === "exports")
    ) {
      found = true;
    }
    if (!found) ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

function isTopLevelDeclaration(node, sourceFile) {
  let current = node;
  while (current.parent && current.parent !== sourceFile) {
    current = current.parent;
    if (
      (ts.isFunctionLike(current) || ts.isClassLike(current)) &&
      current.name !== node
    ) {
      return false;
    }
  }
  return current.parent === sourceFile;
}

function isDeclarationName(identifier, symbol) {
  return (symbol.declarations ?? []).some(
    (declaration) => declaration.name === identifier,
  );
}

function isExportedBinding(name, sourceFile, checker) {
  const symbol = checker.getSymbolAtLocation(name);
  let declaration = name.parent;
  while (declaration && declaration !== sourceFile) {
    if (ts.canHaveModifiers(declaration)) {
      const modifiers = ts.getModifiers(declaration) ?? [];
      if (
        modifiers.some(
          (modifier) =>
            modifier.kind === ts.SyntaxKind.ExportKeyword ||
            modifier.kind === ts.SyntaxKind.DefaultKeyword,
        )
      ) {
        return true;
      }
    }
    declaration = declaration.parent;
  }

  if (!symbol) return false;
  for (const statement of sourceFile.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue;
    }
    for (const specifier of statement.exportClause.elements) {
      const localName = specifier.propertyName ?? specifier.name;
      if (checker.getSymbolAtLocation(localName) === symbol) return true;
    }
  }
  return false;
}

function addBindingNames(name, ruleId, add) {
  if (ts.isIdentifier(name)) {
    add(name, ruleId);
    return;
  }
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        addBindingNames(element.name, ruleId, add);
      }
    }
  }
}

function referencedSymbols(sourceFiles, checker) {
  const referenced = new Set();
  for (const candidateFile of sourceFiles) {
    function count(node) {
      if (ts.isIdentifier(node)) {
        const symbol =
          ts.isShorthandPropertyAssignment(node.parent) &&
          node.parent.name === node
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
        if (symbol && !isDeclarationName(node, symbol)) {
          referenced.add(symbol);
        }
      }
      ts.forEachChild(node, count);
    }
    count(candidateFile);
  }

  return referenced;
}

function collectUnusedBindings(
  referenced,
  sourceFile,
  root,
  checker,
  findings,
) {
  const candidates = [];
  const moduleLike =
    ts.isExternalModule(sourceFile) || hasCommonJsSyntax(sourceFile);

  function add(name, ruleId) {
    if (!name || !ts.isIdentifier(name)) return;
    if (ruleId === "unused-parameter" && name.text.startsWith("_")) return;
    if (!moduleLike && isTopLevelDeclaration(name, sourceFile)) return;
    const symbol = checker.getSymbolAtLocation(name);
    if (
      symbol &&
      (ruleId === "unused-parameter" ||
        !isExportedBinding(name, sourceFile, checker))
    ) {
      candidates.push({ name, symbol, ruleId });
    }
  }

  function collect(node) {
    if (ts.isVariableDeclaration(node)) {
      const ruleId =
        node.parent.flags & ts.NodeFlags.Const
          ? "unused-constant"
          : "unused-variable";
      addBindingNames(node.name, ruleId, add);
    } else if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node)
    ) {
      add(node.name, "unused-function");
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      add(node.name, "unused-class");
    } else if (ts.isParameter(node)) {
      addBindingNames(node.name, "unused-parameter", add);
    } else if (ts.isImportClause(node)) {
      add(node.name, "unused-import");
    } else if (ts.isImportEqualsDeclaration(node)) {
      add(node.name, "unused-import");
    } else if (ts.isNamespaceImport(node)) {
      add(node.name, "unused-import");
    } else if (ts.isImportSpecifier(node)) {
      add(node.name, "unused-import");
    } else if (
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node)
    ) {
      add(node.name, "unused-type");
    }
    ts.forEachChild(node, collect);
  }
  collect(sourceFile);

  // Top-level module functions whose only references occur within a closed
  // group of otherwise unreferenced functions cannot be reached from outside
  // that group. Treat exports, references from other statements, and eval as
  // roots. This is detection only: no function is removed.
  const deadFunctions = new Set();
  if (
    ts.isExternalModule(sourceFile) &&
    !sourceFile.parseDiagnostics.length &&
    !/\beval\b|\/\*\*/u.test(sourceFile.text)
  ) {
    const declarations = new Map();
    for (const candidate of candidates) {
      const declaration = candidate.name.parent;
      if (
        candidate.ruleId === "unused-function" &&
        ts.isFunctionDeclaration(declaration) &&
        declaration.parent === sourceFile &&
        declaration.body &&
        candidate.symbol.declarations?.length === 1
      ) {
        declarations.set(candidate.symbol, declaration);
      }
    }
    const owners = new Map(
      [...declarations].map(([symbol, node]) => [node, symbol]),
    );
    const edges = new Map(
      [...declarations.keys()].map((symbol) => [symbol, new Set()]),
    );
    const roots = new Set();
    let hasEval = false;
    function visit(node, owner) {
      if (owners.has(node)) owner = owners.get(node);
      if (ts.isIdentifier(node)) {
        if (node.text === "eval") hasEval = true;
        const symbol =
          ts.isShorthandPropertyAssignment(node.parent) &&
          node.parent.name === node
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
        if (declarations.has(symbol) && !isDeclarationName(node, symbol)) {
          if (owner) edges.get(owner).add(symbol);
          else roots.add(symbol);
        }
      }
      if (ts.isExportSpecifier(node)) {
        const symbol = checker.getExportSpecifierLocalTargetSymbol(node);
        if (declarations.has(symbol)) roots.add(symbol);
      }
      ts.forEachChild(node, (child) => visit(child, owner));
    }
    visit(sourceFile, undefined);
    const reachable = new Set();
    const pending = [...roots];
    while (pending.length) {
      const current = pending.pop();
      if (reachable.has(current)) continue;
      reachable.add(current);
      for (const next of edges.get(current)) pending.push(next);
    }
    for (const symbol of declarations.keys()) {
      if (!hasEval && !reachable.has(symbol)) deadFunctions.add(symbol);
    }
  }
  for (const candidate of candidates) {
    if (
      referenced.has(candidate.symbol) &&
      !deadFunctions.has(candidate.symbol)
    )
      continue;
    findings.push(
      createFinding(
        sourceFile,
        root,
        candidate.ruleId,
        candidate.name,
        referenced.has(candidate.symbol) && deadFunctions.has(candidate.symbol)
          ? `${candidate.name.text} is referenced only by unreachable local functions.`
          : `${candidate.name.text} is declared but never read.`,
      ),
    );
  }
}

function analyzeCompilerDiagnostics(sourceFile, root, diagnostics, findings) {
  for (const diagnostic of diagnostics) {
    if (diagnostic.file !== sourceFile || diagnostic.start === undefined)
      continue;
    const ruleId = DIAGNOSTIC_RULES.get(diagnostic.code);
    if (!ruleId) continue;
    const node = getSmallestNodeAt(sourceFile, diagnostic.start);
    const message = ts.flattenDiagnosticMessageText(
      diagnostic.messageText,
      " ",
    );
    findings.push(createFinding(sourceFile, root, ruleId, node, message));
  }
}

export function listRules() {
  return RULES.map((rule) => ({ ...rule }));
}

function collectBindingSymbols(name, checker, symbols) {
  if (ts.isIdentifier(name)) {
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol) symbols.add(symbol);
    return;
  }
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingSymbols(element.name, checker, symbols);
      }
    }
  }
}

function getExternalSymbolIdentity(symbol, identifier, root) {
  const declarations =
    symbol?.declarations ??
    (symbol?.valueDeclaration ? [symbol.valueDeclaration] : []);
  const importBindings = [];

  for (const declaration of declarations) {
    let importDeclaration;
    let binding;

    if (ts.isImportSpecifier(declaration)) {
      importDeclaration = declaration.parent.parent.parent;
      binding = [
        "named",
        declaration.propertyName?.text ?? declaration.name.text,
        Boolean(
          declaration.isTypeOnly || importDeclaration.importClause?.isTypeOnly,
        ),
      ];
    } else if (ts.isNamespaceImport(declaration)) {
      importDeclaration = declaration.parent.parent;
      binding = ["namespace"];
    } else if (ts.isImportClause(declaration)) {
      importDeclaration = declaration.parent;
      binding = ["default", Boolean(declaration.isTypeOnly)];
    } else if (ts.isImportEqualsDeclaration(declaration)) {
      const reference = declaration.moduleReference;
      if (
        ts.isExternalModuleReference(reference) &&
        reference.expression &&
        ts.isStringLiteralLike(reference.expression)
      ) {
        importBindings.push(["import-equals", reference.expression.text]);
      }
      continue;
    }

    if (
      importDeclaration &&
      ts.isImportDeclaration(importDeclaration) &&
      ts.isStringLiteralLike(importDeclaration.moduleSpecifier)
    ) {
      const specifier = importDeclaration.moduleSpecifier.text;
      const moduleIdentity =
        specifier.startsWith(".") || path.isAbsolute(specifier)
          ? path
              .relative(
                root,
                path.resolve(
                  path.dirname(importDeclaration.getSourceFile().fileName),
                  specifier,
                ),
              )
              .split(path.sep)
              .join("/")
          : specifier;
      importBindings.push([moduleIdentity, ...binding]);
    }
  }

  if (importBindings.length > 0) {
    importBindings.sort((left, right) =>
      compareText(JSON.stringify(left), JSON.stringify(right)),
    );
    return ["imports", importBindings];
  }

  const declarationIdentities = declarations.map((declaration) => {
    const declarationFile = declaration.getSourceFile();
    const declarationPath = path
      .relative(root, declarationFile.fileName)
      .split(path.sep)
      .join("/");
    const declarationName = declaration.name?.getText?.(declarationFile) ?? "";
    return [
      declarationPath,
      declaration.kind,
      declarationName,
      declaration.getStart(declarationFile),
    ];
  });

  if (declarationIdentities.length > 0) {
    declarationIdentities.sort((left, right) =>
      compareText(JSON.stringify(left), JSON.stringify(right)),
    );
    return ["declarations", declarationIdentities];
  }

  return ["unresolved", symbol?.getName?.() ?? identifier.text];
}

function getFunctionBodyFingerprint(
  functionNode,
  sourceFile,
  checker,
  root,
  includeStatements = false,
) {
  const localSymbols = new Set();

  if (
    (ts.isFunctionDeclaration(functionNode) ||
      ts.isFunctionExpression(functionNode)) &&
    functionNode.name
  ) {
    collectBindingSymbols(functionNode.name, checker, localSymbols);
  }

  for (const parameter of functionNode.parameters ?? []) {
    collectBindingSymbols(parameter.name, checker, localSymbols);
  }

  function collectLocals(node) {
    if (
      ts.isParameter(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isTypeParameterDeclaration(node)
    ) {
      if (node.name) collectBindingSymbols(node.name, checker, localSymbols);
    }
    if (ts.isCatchClause(node) && node.variableDeclaration) {
      collectBindingSymbols(
        node.variableDeclaration.name,
        checker,
        localSymbols,
      );
    }
    ts.forEachChild(node, collectLocals);
  }

  collectLocals(functionNode.body);

  const normalizedNames = new Map();
  let nextName = 0;

  function getLocalSymbolIndex(symbol) {
    if (!normalizedNames.has(symbol)) {
      normalizedNames.set(symbol, nextName++);
    }
    return normalizedNames.get(symbol);
  }

  // Keep the structural data unencoded until the root. Re-encoding a JSON
  // string at every ancestor doubles its escapes at every level of nesting.
  function serialize(node) {
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      !node.propertyName &&
      !node.dotDotDotToken &&
      ts.isIdentifier(node.name)
    ) {
      const valueSymbol = checker.getSymbolAtLocation(node.name);
      const valueIdentity =
        valueSymbol && localSymbols.has(valueSymbol)
          ? ["local", getLocalSymbolIndex(valueSymbol)]
          : getExternalSymbolIdentity(valueSymbol, node.name, root);
      return [
        "object-binding-shorthand",
        node.name.text,
        valueIdentity,
        node.initializer ? serialize(node.initializer) : null,
      ];
    }

    if (ts.isShorthandPropertyAssignment(node)) {
      const valueSymbol = checker.getShorthandAssignmentValueSymbol(node);
      const valueIdentity =
        valueSymbol && localSymbols.has(valueSymbol)
          ? ["local", getLocalSymbolIndex(valueSymbol)]
          : getExternalSymbolIdentity(valueSymbol, node.name, root);
      return [
        "shorthand-property",
        node.name.text,
        valueIdentity,
        node.objectAssignmentInitializer
          ? serialize(node.objectAssignmentInitializer)
          : null,
      ];
    }

    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol && localSymbols.has(symbol)) {
        return ["identifier", "local", getLocalSymbolIndex(symbol)];
      }
      return [
        "identifier",
        "external",
        getExternalSymbolIdentity(symbol, node, root),
      ];
    }

    const children = [];
    ts.forEachChild(node, (child) => {
      children.push(serialize(child));
    });

    if (children.length === 0) {
      return [node.kind, node.getText(sourceFile)];
    }
    return [node.kind, children];
  }

  const body = serialize(functionNode.body);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(body))
    .digest("hex");
  if (!includeStatements) return { fingerprint };
  const statements = body[1].map((statement) =>
    createHash("sha256").update(JSON.stringify(statement)).digest("hex"),
  );
  return { fingerprint, statements };
}

function createDuplicateAnalyzer(
  root,
  checker,
  detectNearDuplicates = false,
  minimumStatements = 4,
) {
  const firstByFingerprint = new Map();
  const statementIndex = new Map();
  const candidates = [];
  const maxCandidates = 2000;
  let remainingCharacters = 32_000_000;
  let remainingBodies = 20_000;

  function findSimilar(statements, fingerprint) {
    const possible = new Set();
    for (const statement of new Set(statements)) {
      for (const index of statementIndex.get(statement) ?? []) {
        possible.add(index);
        if (possible.size >= 64) break;
      }
      if (possible.size >= 64) break;
    }
    let best;
    for (const index of possible) {
      const candidate = candidates[index];
      if (candidate.fingerprint === fingerprint) continue;
      const maxLength = Math.max(
        statements.length,
        candidate.statements.length,
      );
      if (
        Math.min(statements.length, candidate.statements.length) / maxLength <
        0.8
      )
        continue;
      const counts = new Map();
      for (const statement of candidate.statements)
        counts.set(statement, (counts.get(statement) ?? 0) + 1);
      let shared = 0;
      for (const statement of statements) {
        const count = counts.get(statement) ?? 0;
        if (count > 0) {
          shared++;
          counts.set(statement, count - 1);
        }
      }
      const similarity = shared / maxLength;
      if (
        shared >= 4 &&
        similarity >= 0.8 &&
        (!best || similarity > best.similarity)
      )
        best = { ...candidate, similarity };
    }
    return best;
  }

  return function inspectDuplicates(sourceFile, findings) {
    if (
      sourceFile.parseDiagnostics.length > 0 ||
      /\.(?:generated|gen|min)\.[cm]?[jt]sx?$/i.test(sourceFile.fileName) ||
      /(?:^|[\\/])(?:__generated__|generated)[\\/]/i.test(
        path.relative(root, sourceFile.fileName),
      ) ||
      /^\s*(?:\/\/|\/\*+)[^\n]*(?:@generated\b|auto-generated|generated by)/i.test(
        sourceFile.text.slice(0, 512),
      )
    )
      return;

    function visit(node) {
      if (
        ts.isFunctionLike(node) &&
        node.body &&
        ts.isBlock(node.body) &&
        node.body.statements.length >= minimumStatements &&
        node.body.statements.filter(
          (statement) => !ts.isEmptyStatement(statement),
        ).length >= minimumStatements &&
        node.body.end - node.body.pos <= 1_000_000
      ) {
        const size = node.body.end - node.body.pos;
        if (remainingBodies <= 0 || remainingCharacters < size)
          throw new Error(
            "Duplicate analysis limit exceeded. Narrow the selected project files.",
          );
        remainingBodies--;
        remainingCharacters -= size;
        const indexNear =
          detectNearDuplicates &&
          candidates.length < maxCandidates &&
          node.body.statements.length >= 5 &&
          node.body.statements.length <= 64;
        const { fingerprint, statements } = getFunctionBodyFingerprint(
          node,
          sourceFile,
          checker,
          root,
          indexNear,
        );
        const previous = firstByFingerprint.get(fingerprint);
        if (!previous && indexNear) {
          const similar = findSimilar(statements, fingerprint);
          if (similar) {
            const otherPath = path
              .relative(root, similar.filePath)
              .split(path.sep)
              .join("/");
            findings.push(
              createFinding(
                sourceFile,
                root,
                "near-duplicate-code",
                node.name ?? node,
                `Function body shares ${Math.round(similar.similarity * 100)}% of statements with a function in ${otherPath}. Review for possible duplication.`,
              ),
            );
            return; // Suppress nested matches already covered by this report.
          }
          const index = candidates.length;
          candidates.push({
            fingerprint,
            statements,
            filePath: sourceFile.fileName,
          });
          for (const statement of new Set(statements)) {
            const entries = statementIndex.get(statement) ?? [];
            if (entries.length < 32) entries.push(index);
            statementIndex.set(statement, entries);
          }
        }

        if (previous) {
          const previousFilePath = path
            .relative(root, previous.filePath)
            .split(path.sep)
            .join("/");
          findings.push(
            createFinding(
              sourceFile,
              root,
              "duplicate-code",
              node.name ?? node,
              `Function body duplicates code in ${previousFilePath}.`,
            ),
          );
          return; // The entire body, including nested functions, is covered.
        } else {
          firstByFingerprint.set(fingerprint, {
            filePath: sourceFile.fileName,
          });
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  };
}

class StreamingFileFindings extends Array {
  push(...items) {
    if (this.length + items.length > 50000)
      throw new Error("Streaming finding limit exceeded for one file.");
    return super.push(...items);
  }
}

export async function analyzeProject({
  root = process.cwd(),
  config,
  changedFiles,
  sourceOverrides,
  onFinding,
  cache = false,
  signal,
} = {}) {
  if (onFinding !== undefined && typeof onFinding !== "function")
    throw new TypeError("Expected a finding callback.");
  if (!config || typeof config !== "object") {
    throw new TypeError("A Cleanser configuration object is required.");
  }
  if (
    changedFiles !== undefined &&
    (!Array.isArray(changedFiles) ||
      changedFiles.some(
        (filePath) => typeof filePath !== "string" || filePath.length === 0,
      ))
  ) {
    throw new TypeError(
      '"changedFiles" must be an array of project-relative paths.',
    );
  }

  if (
    sourceOverrides !== undefined &&
    (!(sourceOverrides instanceof Map) ||
      [...sourceOverrides].some(
        ([filePath, source]) =>
          typeof filePath !== "string" || typeof source !== "string",
      ))
  ) {
    throw new TypeError(
      '"sourceOverrides" must be a Map of absolute paths to source strings.',
    );
  }

  const absoluteRoot = path.resolve(root);
  const changedPathSet =
    changedFiles === undefined
      ? undefined
      : new Set(changedFiles.map((filePath) => filePath.replace(/\\/g, "/")));
  const budget = createScanBudget(config, signal);
  const discoveredFiles = await collectProjectFiles(absoluteRoot, config, {
    signal,
    onDiscover: (n) => budget.discover(n),
  });
  const selected = discoveredFiles.filter(
    (filePath) =>
      !changedPathSet ||
      changedPathSet.has(
        path.relative(absoluteRoot, filePath).split(path.sep).join("/"),
      ),
  );
  const files = [];
  const inputs = [];
  for (const filePath of selected) {
    const ext = path.extname(filePath).toLowerCase();
    if (!(await isSafeProjectFile(absoluteRoot, filePath))) continue;
    if (ANALYZABLE_EXTENSIONS.has(ext)) files.push(filePath);
    else if (
      ![".toml", ".xml", ".svg"].includes(ext) &&
      !grammars[ext] &&
      !componentExtensions.has(ext) &&
      !scriptExtensions.has(ext)
    )
      continue;
    await budget.beforeRead(filePath, sourceOverrides?.get(filePath));
    inputs.push(filePath);
  }
  const sourceByPath = new Map();
  for (const filePath of files) {
    const absolutePath = path.normalize(path.resolve(filePath));
    const suppliedSource = sourceOverrides?.get(absolutePath);
    await budget.beforeRead(filePath, suppliedSource);
    const source = suppliedSource ?? (await readCachedText(filePath));
    budget.afterRead(filePath, source);
    sourceByPath.set(path.normalize(filePath), source);
  }

  // Editor overrides, streaming and filtered scans remain uncached.
  let cacheKey;
  if (cache && !sourceOverrides && !onFinding && changedFiles === undefined) {
    cacheKey = await analysisCacheKey(
      absoluteRoot,
      config,
      inputs,
      sourceByPath,
    ).catch(() => undefined);
    if (cacheKey) {
      const cached = await readAnalysisCache(absoluteRoot, cacheKey);
      if (cached) {
        for (const item of cached) budget.finding();
        return cached;
      }
    }
  }

  const options = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    noLib: true,
    noResolve: true,
    allowUnreachableCode: false,
    // Ask TypeScript to report labels that are never targeted by break/continue.
    allowUnusedLabels: false,
    skipLibCheck: true,
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (
    fileName,
    languageVersion,
    onError,
    shouldCreateNewSourceFile,
  ) => {
    const source = sourceByPath.get(path.normalize(path.resolve(fileName)));
    if (source !== undefined) {
      return ts.createSourceFile(
        fileName,
        source,
        languageVersion,
        true,
        scriptKind(fileName),
      );
    }
    return getSourceFile(
      fileName,
      languageVersion,
      onError,
      shouldCreateNewSourceFile,
    );
  };
  const program = ts.createProgram({ rootNames: files, options, host });
  const sourceFiles = program
    .getSourceFiles()
    .filter((sourceFile) =>
      sourceByPath.has(path.normalize(path.resolve(sourceFile.fileName))),
    );
  const sourceFileByPath = new Map(
    sourceFiles.map((sourceFile) => [
      path.normalize(path.resolve(sourceFile.fileName)),
      sourceFile,
    ]),
  );
  const checker = program.getTypeChecker();
  const referenced = referencedSymbols(sourceFiles, checker);
  const nearDuplicateEnabled = Boolean(
    (config.analysis?.rules?.["near-duplicate-code"] &&
      config.analysis.rules["near-duplicate-code"] !== "off") ||
    config.overrides?.some(
      (override) =>
        override.rules?.["near-duplicate-code"] &&
        override.rules["near-duplicate-code"] !== "off",
    ),
  );
  const duplicates = createDuplicateAnalyzer(
    absoluteRoot,
    checker,
    nearDuplicateEnabled,
    config.analysis?.duplicate_min_statements,
  );
  const graph = await buildDependencyGraph({
    root: absoluteRoot,
    sourceOverrides: sourceByPath,
    config,
    discoveredFiles,
    budget,
    cache: cache && !sourceOverrides,
  });
  const broken = new Map();
  for (const edge of graph.brokenImports) {
    if (!broken.has(edge.sourcePath)) broken.set(edge.sourcePath, []);
    broken.get(edge.sourcePath).push(edge);
  }
  const cycles = new Map(
    graph.cycles.map((cycle) => [cycle[0], { cycle, members: new Set(cycle) }]),
  );
  for (const edge of graph.edges) {
    const group = cycles.get(edge.sourcePath);
    if (group && !group.edge && group.members.has(edge.targetPath))
      group.edge = edge;
  }
  // Keep the compiler and module indexes for project semantics. Release each
  // file's diagnostics before analyzing the next file when a sink is provided.
  const output = [];
  if (path.sep !== "/")
    inputs.sort((a, b) =>
      compareText(a.split(path.sep).join("/"), b.split(path.sep).join("/")),
    );
  const probeBudget = { remaining: 32 };
  for (const filePath of inputs) {
    budget.checkpoint();
    const relative = path
      .relative(absoluteRoot, filePath)
      .split(path.sep)
      .join("/");
    const sourceFile = sourceFileByPath.get(path.normalize(filePath));
    const findings = onFinding ? new StreamingFileFindings() : [];
    if (!sourceFile) {
      const ext = path.extname(filePath).toLowerCase();
      if (!(await isSafeProjectFile(absoluteRoot, filePath)))
        throw new Error("Analysis input changed during discovery.");
      const override = sourceOverrides?.get(filePath);
      await budget.beforeRead(filePath, override);
      const source = override ?? (await readCachedText(filePath));
      budget.afterRead(filePath, source);
      if (componentExtensions.has(ext) || scriptExtensions.has(ext))
        sourceByPath.set(path.normalize(path.resolve(filePath)), source);
      const issues = componentExtensions.has(ext)
        ? await inspectComponent(source, relative)
        : scriptExtensions.has(ext)
          ? await inspectScript(source, relative)
          : grammars[ext]
            ? (await inspectLanguage(source, relative)).findings
            : await inspectData(source, relative);
      for (const issue of issues) findings.push(issue);
    } else {
      analyzeComments(sourceFile, absoluteRoot, findings);
      const syntax = program.getSyntacticDiagnostics(sourceFile);
      for (const diagnostic of syntax) {
        const node = getSmallestNodeAt(sourceFile, diagnostic.start ?? 0);
        findings.push(
          createFinding(
            sourceFile,
            absoluteRoot,
            "syntax-error",
            node,
            ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
            "error",
          ),
        );
      }
      analyzeCompilerDiagnostics(
        sourceFile,
        absoluteRoot,
        [...syntax, ...program.getSemanticDiagnostics(sourceFile)],
        findings,
      );
      analyzeTree(
        sourceFile,
        absoluteRoot,
        checker,
        findings,
        program,
        probeBudget,
      );
      collectUnusedBindings(
        referenced,
        sourceFile,
        absoluteRoot,
        checker,
        findings,
      );

      duplicates(sourceFile, findings);
      for (const edge of broken.get(relative) ?? [])
        findings.push(
          createFinding(
            sourceFile,
            absoluteRoot,
            "broken-import",
            getSmallestNodeAt(sourceFile, edge.start),
            `Relative import "${edge.specifier}" does not resolve inside the configured project files.`,
          ),
        );
      const component = cycles.get(relative);
      if (component?.edge)
        findings.push(
          createFinding(
            sourceFile,
            absoluteRoot,
            "circular-dependency",
            getSmallestNodeAt(sourceFile, component.edge.start),
            `Circular dependency component contains: ${component.cycle.join(", ")}.`,
          ),
        );
    }
    const fileConfig = resolveFileConfig(config, relative);
    const unique = new Map();
    for (const finding of findings) {
      if (changedPathSet && !changedPathSet.has(finding.filePath)) continue;

      const configuredSeverity = fileConfig.analysis?.rules?.[finding.ruleId];
      if (
        configuredSeverity === "off" ||
        (finding.ruleId === "near-duplicate-code" && !configuredSeverity)
      )
        continue;
      const effectiveFinding = configuredSeverity
        ? { ...finding, severity: configuredSeverity }
        : finding;
      const key = `${finding.filePath}\0${finding.ruleId}\0${finding.start}\0${finding.message}`;
      if (!unique.has(key)) unique.set(key, effectiveFinding);
    }

    const source = sourceByPath.get(
      path.normalize(path.resolve(absoluteRoot, relative)),
    );
    const suppressed =
      source === undefined ? new Map() : ignoredLines(source, ts, relative);
    const ordered = [...unique.values()]
      .filter((finding) => {
        const rules = suppressed.get(finding.line);
        return !rules?.has("*") && !rules?.has(finding.ruleId);
      })
      .sort(
        (left, right) =>
          compareText(left.filePath, right.filePath) ||
          left.start - right.start ||
          compareText(left.ruleId, right.ruleId),
      );

    for (const item of ordered) {
      budget.finding();
      if (onFinding) await onFinding(item);
      else output.push(item);
    }
  }
  budget.checkpoint();
  if (cacheKey) {
    // Recheck inputs before publishing a result from this snapshot.
    const currentFiles = await collectProjectFiles(absoluteRoot, config).catch(
      () => [],
    );
    const currentInputs = currentFiles.filter((file) => {
      const ext = path.extname(file).toLowerCase();
      return (
        ANALYZABLE_EXTENSIONS.has(ext) ||
        [".toml", ".xml", ".svg"].includes(ext) ||
        Boolean(grammars[ext]) ||
        componentExtensions.has(ext) ||
        scriptExtensions.has(ext)
      );
    });
    const currentKey = await analysisCacheKey(
      absoluteRoot,
      config,
      currentInputs,
      new Map(),
    ).catch(() => undefined);
    if (currentKey === cacheKey)
      await writeAnalysisCache(absoluteRoot, cacheKey, output);
  }
  return output;
}
