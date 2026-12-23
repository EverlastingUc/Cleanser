import crypto from "node:crypto";
import { builtinModules } from "node:module";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import YAML from "yaml";
import { isSafeProjectFile, matchesPattern } from "./cleaner.js";
import { auditMarkdownDocuments } from "./documentation-audit.js";
import { buildDependencyGraph } from "./dependency-graph.js";
import { detectProjectFrameworks } from "./framework-detection.js";
import { analyzeProjectFrameworks } from "./framework-analysis.js";

const SKIPPED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  ".cleanser-history",
  ".cleanser-cache",
  ".cleanser-extensions",
  ".cleanser-workspace-backups",
  ".cleanser-journal",
]);
const BUILD_DIRECTORIES = new Set([
  "build",
  "coverage",
  "dist",
  "out",
  "target",
  ".next",
  ".nuxt",
]);
const CONFIGURATION_FILE =
  /^(?:\.cleanser\.(?:clns|json)|tsconfig(?:\.[^.]+)?\.json|jsconfig\.json|\.prettierrc(?:\..+)?|prettier\.config\..+|\.eslintrc(?:\..+)?|eslint\.config\..+|babel\.config\..+|webpack\.config\..+)$/i;
const DEPENDENCY_CONFIGURATION_FILE =
  /^(?:\.babelrc(?:\..+)?|\.browserslistrc|\.stylelintrc(?:\..+)?|\.postcssrc(?:\..+)?|(?:vite|vitest|jest|rollup|postcss|tailwind|stylelint|next|nuxt|svelte|astro|webpack|babel)\.config\.(?:[cm]?[jt]s|json|ya?ml)|angular\.json)$/i;
const REQUIRED_IGNORE_ENTRIES = [
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".cleanser-backups",
  ".cleanser-history",
  ".cleanser-journal",
];
const SOURCE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);
const TEST_FILE_PATTERN =
  /(?:^|\/)(?:__tests__\/.*|test\/.*|test(?:-.*)?\.[cm]?[jt]sx?|.*[.-](?:test|spec)\.[cm]?[jt]sx?)$/i;
const TEST_CALL_NAMES = new Set([
  "test",
  "it",
  "describe",
  "suite",
  "context",
  "specify",
]);
const ASSET_EXTENSIONS = new Set([
  ".avif",
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".mp3",
  ".mp4",
  ".ogg",
  ".otf",
  ".pdf",
  ".png",
  ".svg",
  ".ttf",
  ".wav",
  ".webm",
  ".webp",
  ".woff",
  ".woff2",
]);
const ASSET_REFERENCE_EXTENSIONS = new Set([
  ".astro",
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".jsx",
  ".json",
  ".jsonc",
  ".md",
  ".mdx",
  ".mjs",
  ".mts",
  ".scss",
  ".svelte",
  ".ts",
  ".tsx",
  ".vue",
  ".yaml",
  ".yml",
]);
const MAX_REFERENCE_SOURCE_BYTES = 2_000_000;
const MAX_TOTAL_REFERENCE_SOURCE_BYTES = 32_000_000;
const MAX_REFERENCE_FILE_COUNT = 10_000;
const MAX_ASSET_REFERENCE_COMPARISONS = 2_000_000;
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
const BUILTIN_MODULES = new Set(
  builtinModules.flatMap((name) => [name, name.replace(/^node:/, "")]),
);
const AUDIT_GRAPH_CONFIG = {
  files: {
    include: [
      "**/*.js",
      "**/*.jsx",
      "**/*.ts",
      "**/*.tsx",
      "**/*.mjs",
      "**/*.cjs",
      "**/*.mts",
      "**/*.cts",
    ],
    exclude: [
      "node_modules/**",
      ".git/**",
      "dist/**",
      "build/**",
      "coverage/**",
      "out/**",
      "target/**",
      ".next/**",
      ".nuxt/**",
      ".cleanser-backups/**",
      ".cleanser-history/**",
      ".cleanser-journal/**",
    ],
  },
  safety: { protected_paths: [] },
};

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function relativePath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join("/") || ".";
}

function finding(filePath, ruleId, message, severity = "info") {
  return {
    filePath,
    line: 1,
    column: 1,
    severity,
    ruleId,
    message,
  };
}

function packageNameFromSpecifier(specifier) {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("\\") ||
    specifier.startsWith("@/") ||
    specifier.startsWith("~/") ||
    /^[a-z][a-z\d+.-]*:/i.test(specifier)
  ) {
    return undefined;
  }
  const segments = specifier.split("/");
  if (specifier.startsWith("@") && segments.length < 2) return undefined;
  return specifier.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : segments[0];
}

function isBuiltinSpecifier(specifier, packageName) {
  const normalized = specifier.replace(/^node:/, "");
  return (
    BUILTIN_MODULES.has(specifier) ||
    BUILTIN_MODULES.has(normalized) ||
    BUILTIN_MODULES.has(packageName)
  );
}

function collectExternalImports(sourceText, fileName) {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const imports = new Set();
  const references = new Set();
  const moduleUrls = new Set();
  let dynamicCount = 0;
  let firstDynamic;
  function staticString(node, depth = 0) {
    if (!node || depth > 32) return undefined;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node))
      return staticString(node.expression, depth + 1);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = staticString(node.left, depth + 1);
      const right = staticString(node.right, depth + 1);
      if (left !== undefined && right !== undefined) return left + right;
    }
    return undefined;
  }
  const add = (specifier, runtimeImport = true) => {
    const packageName = packageNameFromSpecifier(specifier);
    if (packageName && !isBuiltinSpecifier(specifier, packageName)) {
      references.add(packageName);
      if (runtimeImport) imports.add(packageName);
    }
  };
  function recordDynamic(node) {
    dynamicCount++;
    if (!firstDynamic) {
      const position = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      firstDynamic = {
        line: position.line + 1,
        column: position.character + 1,
      };
    }
  }

  // Only use a dynamic prefix as evidence against removal. It cannot
  // establish a missing dependency or resolve a module for execution.
  const choices = new Map();
  function rememberChoices(node) {
    if (
      !ts.isIdentifier(node.name) ||
      !node.initializer ||
      !ts.isVariableDeclarationList(node.parent) ||
      !(node.parent.flags & ts.NodeFlags.Const)
    )
      return;
    const value = node.initializer;
    const alternatives = ts.isConditionalExpression(value)
      ? [value.whenTrue, value.whenFalse]
      : [value];
    const names = alternatives
      .map((item) => staticString(item))
      .filter(
        (name) => name && name.length <= 214 && NPM_PACKAGE_NAME.test(name),
      );
    if (names.length) {
      const key = node.name.text;
      const previous = choices.get(key) ?? new Set();
      for (const name of names) if (previous.size < 16) previous.add(name);
      choices.set(key, previous);
    }
  }

  function possiblePackage(node, depth = 0) {
    if (!node || depth > 32) return;
    if (ts.isParenthesizedExpression(node))
      return possiblePackage(node.expression, depth + 1);
    if (ts.isTemplateExpression(node)) {
      if (node.head.text.includes("/")) addPrefix(node.head.text);
      else if (
        node.head.text === "" &&
        node.templateSpans[0].literal.text.startsWith("/")
      )
        addChoice(node.templateSpans[0].expression);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      if (ts.isStringLiteralLike(node.left)) addPrefix(node.left.text);
      else if (
        ts.isIdentifier(node.left) &&
        ts.isStringLiteralLike(node.right) &&
        node.right.text.startsWith("/")
      )
        addChoice(node.left);
      else possiblePackage(node.left, depth + 1);
    }
  }

  function addPrefix(prefix) {
    const name = PACKAGE_REFERENCE_PREFIX.exec(prefix)?.[1];
    if (name && prefix.startsWith(name + "/")) add(name, false);
  }

  function addChoice(identifier) {
    if (ts.isIdentifier(identifier))
      for (const name of choices.get(identifier.text) ?? []) add(name, false);
  }

  function visit(node) {
    if (ts.isVariableDeclaration(node)) rememberChoices(node);
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "URL" &&
      node.arguments?.length === 2
    ) {
      const [target, base] = node.arguments;
      if (
        ts.isStringLiteralLike(target) &&
        /^\.{1,2}\//.test(target.text) &&
        ts.isPropertyAccessExpression(base) &&
        base.name.text === "url" &&
        ts.isMetaProperty(base.expression) &&
        base.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
        base.expression.name.text === "meta"
      )
        moduleUrls.add(target.text);
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression
    ) {
      const value = staticString(node.moduleReference.expression);
      if (value !== undefined) add(value, false);
      else recordDynamic(node);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      add(node.argument.literal.text, false);
    } else if (ts.isCallExpression(node)) {
      const expression = node.expression;
      const runtimeImport =
        (ts.isIdentifier(expression) && expression.text === "require") ||
        expression.kind === ts.SyntaxKind.ImportKeyword;
      const resolutionCall =
        ts.isPropertyAccessExpression(expression) &&
        ts.isIdentifier(expression.expression) &&
        ((expression.expression.text === "require" &&
          expression.name.text === "resolve") ||
          (expression.expression.text === "module" &&
            expression.name.text === "require"));
      if (runtimeImport || resolutionCall) {
        const value = staticString(node.arguments[0]);
        if (value !== undefined) {
          // Additional reference forms inform unused candidates, without
          // broadening the existing missing-dependency rule.
          add(
            value,
            runtimeImport && ts.isStringLiteralLike(node.arguments[0]),
          );
        } else {
          possiblePackage(node.arguments[0]);
          recordDynamic(node);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return {
    imports,
    references,
    moduleUrls,
    dynamicCount,
    firstDynamic,
    parseIncomplete: sourceFile.parseDiagnostics.length > 0,
  };
}

// Discover evidence without importing project modules or evaluating config code.
async function workspaceEvidence(root, projectFiles, manifest) {
  const packages = new Map([[".", manifest]]),
    metadata = new Map();
  const patterns = [],
    inherited = new Set(),
    configData = new Map();
  const budget = evidenceBudget();
  let malformed = 0;
  function addPatterns(dir, values) {
    for (let pattern of Array.isArray(values) ? values : [values]) {
      if (
        typeof pattern !== "string" ||
        pattern.startsWith("!") ||
        pattern.length > 200 ||
        patterns.length >= 128 ||
        (pattern.match(/\*/g)?.length ?? 0) > 5 ||
        pattern.split("/").includes("..")
      )
        continue;
      pattern = pattern.replace(/^<rootDir>\//, "");
      const group = pattern.match(/\{([a-z0-9,]+)\}/i);
      if (group) {
        for (const ext of group[1].split(",").slice(0, 12))
          if (patterns.length < 128)
            patterns.push(path.posix.join(dir, pattern.replace(group[0], ext)));
      } else patterns.push(path.posix.join(dir, pattern));
    }
  }
  for (const file of projectFiles) {
    if (file.split("/").includes(".cleanser-backups")) continue;
    const name = path.posix.basename(file),
      dir = path.posix.dirname(file);
    const nested = name === "package.json" && dir !== ".";
    const runner =
      /^(?:(?:jest|vitest|vite)\.config\.[cm]?[jt]s|jest\.config\.json|\.mocharc\.(?:json|ya?ml))$/i.test(
        name,
      );
    const tsconfig = /^(?:ts|js)config(?:\..+)?\.json$/i.test(name);
    if (!nested && !runner && !tsconfig) continue;
    const text = await budget.readEvidence(root, file);
    if (!nested) metadata.set(file, text);
    if (nested) packages.set(dir, null);
    if (text === undefined) continue;
    if (nested) {
      try {
        const value = JSON.parse(text);
        if (isPlainObject(value)) packages.set(dir, value);
        else malformed++;
      } catch {
        malformed++;
      }
    } else if (tsconfig) {
      const parsed = ts.parseConfigFileTextToJson(file, text);
      if (parsed.error || !isPlainObject(parsed.config)) {
        malformed++;
        continue;
      }
      const value = parsed.config;
      configData.set(file, value);
      for (const ref of [
        value.extends,
        ...(Array.isArray(value.references)
          ? value.references.map((r) => r?.path)
          : []),
      ].flat()) {
        if (typeof ref !== "string") continue;
        const target = path.posix.join(dir, ref);
        inherited.add(target);
        inherited.add(target + ".json");
        inherited.add(path.posix.join(target, "tsconfig.json"));
      }
    } else if (/\.ya?ml$/i.test(name)) {
      try {
        addPatterns(dir, YAML.parse(text, { maxAliasCount: 0 })?.spec);
      } catch {
        malformed++;
      }
    } else {
      // Literal string lists only. Dynamic runner configuration stays unknown.
      const tree = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      function inspect(node) {
        if (
          ts.isPropertyAssignment(node) &&
          (["testMatch", "spec"].includes(node.name.text) ||
            (node.name.text === "include" &&
              (/vitest/.test(name) ||
                node.parent.parent?.name?.text === "test")))
        ) {
          const init = node.initializer;
          for (const item of ts.isArrayLiteralExpression(init)
            ? init.elements
            : [init])
            if (ts.isStringLiteralLike(item)) addPatterns(dir, item.text);
        }
        ts.forEachChild(node, inspect);
      }
      inspect(tree);
    }
  }
  for (const [dir, value] of packages) {
    addPatterns(dir, value?.jest?.testMatch);
    addPatterns(dir, value?.mocha?.spec);
  }
  function owner(file) {
    let dir = path.posix.dirname(file);
    while (dir !== "." && !packages.has(dir)) dir = path.posix.dirname(dir);
    return dir;
  }
  return {
    packages,
    owner,
    patterns,
    configData,
    inherited,
    metadata,
    incomplete: budget.skipped + malformed,
  };
}

function containsRecognizedTestCall(sourceText, fileName) {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  if (sourceFile.parseDiagnostics.length > 0) return true;
  const aliases = new Set(TEST_CALL_NAMES);
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (!statement.importClause) return true;
      const clause = statement.importClause;
      if (clause.isTypeOnly) continue;
      if (clause.name) aliases.add(clause.name.text);
      const names = clause.namedBindings;
      if (names && ts.isNamespaceImport(names)) aliases.add(names.name.text);
      if (names && ts.isNamedImports(names))
        for (const item of names.elements)
          if (!item.isTypeOnly) aliases.add(item.name.text);
    }
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations) {
        const call = declaration.initializer;
        if (
          call &&
          ts.isCallExpression(call) &&
          ts.isIdentifier(call.expression) &&
          call.expression.text === "require"
        ) {
          if (ts.isIdentifier(declaration.name))
            aliases.add(declaration.name.text);
          else
            for (const item of declaration.name.elements)
              if (item.name) aliases.add(item.name.text);
        }
        if (
          call &&
          ts.isIdentifier(call) &&
          aliases.has(call.text) &&
          ts.isIdentifier(declaration.name)
        )
          aliases.add(declaration.name.text);
      }
  }
  let found = false;
  function visit(node) {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      // Imported helpers, computed registration and side-effect loads may register tests.
      if (
        ts.isElementAccessExpression(expression) ||
        expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(expression) &&
          (aliases.has(expression.text) || expression.text === "require"))
      ) {
        found = true;
        return;
      }
      if (
        ts.isPropertyAccessExpression(expression) &&
        (TEST_CALL_NAMES.has(expression.name.text) ||
          (ts.isIdentifier(expression.expression) &&
            aliases.has(expression.expression.text)))
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return found;
}

async function readJsonFile(filePath) {
  try {
    const stats = await fs.lstat(filePath);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      return { exists: false };
    }
    const source = await fs.readFile(filePath, "utf8");
    try {
      const value = JSON.parse(source);
      YAML.parse(source, { uniqueKeys: true });
      return { exists: true, value };
    } catch (error) {
      return { exists: true, error };
    }
  } catch (error) {
    if (error.code === "ENOENT") return { exists: false };
    throw error;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getDependencySections(manifest) {
  const sections = new Map();
  for (const sectionName of DEPENDENCY_SECTIONS) {
    const section = manifest?.[sectionName];
    if (!isPlainObject(section)) continue;
    for (const [name, version] of Object.entries(section)) {
      const entries = sections.get(name) ?? [];
      entries.push({ section: sectionName, version: String(version) });
      sections.set(name, entries);
    }
  }
  return sections;
}

// Restrict metadata paths to ordinary npm package names. Never resolve a
// manifest-controlled path or follow a workspace/node_modules symbolic link.
const NPM_PACKAGE_NAME =
  /^(?:@[a-z0-9_~][a-z0-9._~-]*\/)?[a-z0-9_~][a-z0-9._~-]*$/i;
const PACKAGE_REFERENCE_PREFIX =
  /^((?:@[a-z0-9_~][a-z0-9._~-]*\/)?[a-z0-9_~][a-z0-9._~-]*)(?=$|[\/@])/i;
const MANIFEST_METADATA = new Set([
  ...DEPENDENCY_SECTIONS,
  "name",
  "version",
  "description",
  "keywords",
  "author",
  "contributors",
  "maintainers",
  "license",
  "repository",
  "homepage",
  "bugs",
  "funding",
  "scripts",
  "workspaces",
  "overrides",
  "resolutions",
  "engines",
  "packageManager",
  "peerDependenciesMeta",
]);

function executableNames(entry, fallbackName) {
  if (!isPlainObject(entry)) return [];
  if (typeof entry.bin === "string" && entry.bin) {
    const name =
      typeof entry.name === "string" && NPM_PACKAGE_NAME.test(entry.name)
        ? entry.name
        : fallbackName;
    return [name.split("/").at(-1)];
  }
  if (!isPlainObject(entry.bin)) return [];
  return Object.entries(entry.bin)
    .filter(
      ([binary, target]) =>
        /^[a-z0-9_][a-z0-9._-]*$/i.test(binary) &&
        typeof target === "string" &&
        target.length > 0,
    )
    .map(([binary]) => binary);
}

function lockfileExecutables(lockfile, name) {
  const packages = lockfile?.value?.packages;
  const key = `node_modules/${name}`;
  if (!isPlainObject(packages) || !Object.hasOwn(packages, key)) return [];
  return executableNames(packages[key], name);
}

function addReferenceAlias(index, alias, name) {
  const names = index.get(alias) ?? new Set();
  names.add(name);
  index.set(alias, names);
}

function recordReference(index, token, used) {
  for (const name of index.get(token) ?? []) used.add(name);
}

// Textual mentions are conservative evidence of possible use. Neither
// scripts nor tool configuration are evaluated. Match full tokens so that
// e.g. "eslint-plugin-foo" cannot satisfy the package "foo".
function scanDependencyText(text, references, executables, used) {
  for (const match of text.matchAll(/[@\w./~\\-]+/g)) {
    const token = match[0].replace(/\\/g, "/");
    const name = PACKAGE_REFERENCE_PREFIX.exec(token)?.[1];
    if (name) recordReference(references, name, used);
    if (token.startsWith("@"))
      recordReference(references, token.split("/")[0], used);
    // Explicit node_modules paths also identify a package or executable.
    for (const part of token.split(/(?:^|\/)node_modules\//).slice(1)) {
      const packageName = PACKAGE_REFERENCE_PREFIX.exec(part)?.[1];
      if (packageName) recordReference(references, packageName, used);
    }
    // A scoped package specifier is not an invocation of its leaf command.
    // For path invocations, require a path-like prefix or node_modules/.bin.
    if (
      executables &&
      (!token.includes("/") ||
        /^(?:[.\/]|[a-z]:)|(?:^|\/)node_modules\/\.bin\//i.test(token))
    ) {
      const binary = token.split("/").at(-1).toLowerCase();
      recordReference(executables, binary, used);
      recordReference(
        executables,
        binary.replace(/\.(?:cmd|exe|ps1)$/i, ""),
        used,
      );
    }
  }
}

function configurationAliases(name) {
  const aliases = [];
  // Common plugin/preset shorthand is only used as configuration evidence.
  const match =
    /^(?:(@[^/]+)\/)?(?:eslint-(?:plugin|config)|babel-(?:plugin|preset)|stylelint-(?:plugin|config))-(.+)$/.exec(
      name,
    );
  if (match) aliases.push(match[1] ? `${match[1]}/${match[2]}` : match[2]);
  const babel = /^(@babel)\/(?:plugin|preset)-(.+)$/.exec(name);
  if (babel) aliases.push(`${babel[1]}/${babel[2]}`);
  const scopedPlugin = /^(@[^/]+)\/eslint-plugin$/.exec(name);
  if (scopedPlugin) aliases.push(scopedPlugin[1]);
  return aliases;
}

// Some tools are used implicitly through a conventional configuration or
// component file. A matching filename is possible-use evidence, not proof.
const IMPLICIT_TOOL_REFERENCES = [
  [
    /^(?:tsconfig(?:\..+)?\.json|jsconfig\.json)$|\.[cm]?tsx?$/i,
    ["typescript"],
  ],
  [/^\.prettierrc(?:\..+)?$|^prettier\.config\./i, ["prettier"]],
  [/^\.eslintrc(?:\..+)?$|^eslint\.config\./i, ["eslint"]],
  [/^\.babelrc(?:\..+)?$|^babel\.config\./i, ["@babel/core", "babel-core"]],
  [/^\.postcssrc(?:\..+)?$|^postcss\.config\./i, ["postcss"]],
  [/^\.stylelintrc(?:\..+)?$|^stylelint\.config\./i, ["stylelint"]],
  [/^\.browserslistrc$/i, ["browserslist"]],
  [/^vite\.config\./i, ["vite"]],
  [/^vitest\.config\./i, ["vitest"]],
  [/^jest\.config\./i, ["jest"]],
  [/^rollup\.config\./i, ["rollup"]],
  [/^webpack\.config\./i, ["webpack"]],
  [/^tailwind\.config\./i, ["tailwindcss"]],
  [/^next\.config\./i, ["next"]],
  [/^nuxt\.config\./i, ["nuxt"]],
  [/^svelte\.config\.|\.svelte$/i, ["svelte"]],
  [/^astro\.config\.|\.astro$/i, ["astro"]],
  [/\.vue$/i, ["vue"]],
  [/\.[jt]sx$/i, ["react"]],
  [/^angular\.json$/i, ["@angular/core", "@angular/cli"]],
];

// Independent budgets keep optional configuration reads from starving source analysis.
function evidenceBudget() {
  let remainingBytes = MAX_TOTAL_REFERENCE_SOURCE_BYTES;
  let remainingFiles = MAX_REFERENCE_FILE_COUNT;
  let incompleteCount = 0;

  async function readEvidence(root, relative, optional = false) {
    if (remainingFiles <= 0 || remainingBytes <= 0) {
      incompleteCount++;
      return undefined;
    }
    try {
      if (!(await isSafeProjectFile(root, relative))) {
        if (!optional) incompleteCount++;
        return undefined;
      }
      const absolute = path.join(root, relative);
      const handle = await fs.open(absolute, "r");
      try {
        const stats = await handle.stat();
        const limit = Math.min(MAX_REFERENCE_SOURCE_BYTES, remainingBytes);
        if (!stats.isFile() || !remainingFiles || stats.size > limit) {
          incompleteCount++;
          return undefined;
        }
        remainingFiles--;
        // Read one extra byte to detect growth without an unbounded read.
        const buffer = Buffer.alloc(stats.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(
            buffer,
            offset,
            buffer.length - offset,
            offset,
          );
          if (!bytesRead) break;
          offset += bytesRead;
        }
        remainingBytes -= Math.min(offset, remainingBytes);
        if (offset !== stats.size) {
          incompleteCount++;
          return undefined;
        }
        return new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, offset),
        );
      } finally {
        await handle.close();
      }
    } catch {
      incompleteCount++;
      return undefined;
    }
  }

  return {
    readEvidence,
    get skipped() {
      return incompleteCount;
    },
  };
}

async function addUnusedDependencyCandidates({
  root,
  manifest,
  dependencies,
  workspace,
  lockfile,
  projectFiles,
  sourceReferences,
  firstDynamic,
  dynamicCount,
  incompleteSourceCount,
  findings,
}) {
  const manifestRelative = "package.json";
  const candidates = [...dependencies]
    .filter(
      ([name, entries]) =>
        NPM_PACKAGE_NAME.test(name) &&
        // Ambient types and peer contracts can be consumed without imports.
        !name.startsWith("@types/") &&
        !entries.some(({ section }) => section === "peerDependencies"),
    )
    .map(([name]) => name)
    .sort(compareText);
  if (!candidates.length) return;

  const used = new Set(sourceReferences);
  const references = new Map();
  const configurationReferences = new Map();
  const executables = new Map();
  const budget = evidenceBudget();
  const { readEvidence } = budget;
  let incompleteCount = incompleteSourceCount;
  let dynamicScripts = 0;

  const nestedManifests = [...workspace.packages.entries()]
    .filter(([dir, value]) => dir !== "." && value)
    .map(([, value]) => value);
  incompleteCount += workspace.incomplete;
  const configurationFiles = [];
  for (const relative of projectFiles) {
    // Do not treat stored backups as current dependency usage.
    if (relative.split("/").includes(".cleanser-backups")) continue;
    const basename = path.posix.basename(relative);
    for (const [pattern, names] of IMPLICIT_TOOL_REFERENCES) {
      if (pattern.test(basename)) for (const name of names) used.add(name);
    }
    const scriptFile =
      /\.(?:sh|bash|zsh|ps1|cmd|bat)$/i.test(basename) ||
      /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(relative);
    if (
      scriptFile ||
      CONFIGURATION_FILE.test(basename) ||
      DEPENDENCY_CONFIGURATION_FILE.test(basename) ||
      /\.(?:vue|svelte|astro|css|scss|sass|less|html|mdx)$/i.test(basename)
    ) {
      configurationFiles.push({ relative, scriptFile });
    }
  }

  for (const name of candidates) {
    addReferenceAlias(references, name, name);
    addReferenceAlias(configurationReferences, name, name);
    for (const alias of configurationAliases(name)) {
      addReferenceAlias(configurationReferences, alias, name);
    }
    const lockedBinaries = lockfileExecutables(lockfile, name);
    const binaries = new Set([name.split("/").at(-1), ...lockedBinaries]);
    // A locally installed manifest can provide bin metadata even if the
    // lockfile is missing or old. Only read regular in-project files.
    if (!used.has(name)) {
      const source = await readEvidence(
        root,
        `node_modules/${name}/package.json`,
        true,
      );
      if (source !== undefined) {
        try {
          for (const binary of executableNames(JSON.parse(source), name))
            binaries.add(binary);
        } catch {
          incompleteCount++;
        }
      }
    }
    for (const binary of binaries)
      addReferenceAlias(executables, binary.toLowerCase(), name);
  }

  // Root dependencies can provide tooling for any scanned nested package.
  // A nested declaration is treated as potential shared usage, not as proof
  // of execution. Independent workspace dependency reports are separate.
  for (const nested of nestedManifests) {
    for (const section of DEPENDENCY_SECTIONS) {
      if (!isPlainObject(nested[section])) continue;
      for (const name of Object.keys(nested[section])) {
        if (references.has(name)) used.add(name);
      }
    }
    if (typeof nested.name === "string" && references.has(nested.name)) {
      // Local workspace binaries may be linked into the root PATH.
      for (const binary of executableNames(nested, nested.name)) {
        addReferenceAlias(executables, binary.toLowerCase(), nested.name);
      }
    }
  }

  function recordScript(command) {
    scanDependencyText(command, references, executables, used);
    if (
      /\$(?:\{|\(|[A-Za-z_])|%[A-Za-z_][A-Za-z0-9_]*%|![A-Za-z_][A-Za-z0-9_]*!/.test(
        command,
      )
    ) {
      dynamicScripts++;
    }
  }

  for (const value of [manifest, ...nestedManifests]) {
    if (isPlainObject(value.scripts)) {
      for (const command of Object.values(value.scripts)) {
        if (typeof command !== "string") continue;
        recordScript(command);
      }
    }
    const configuration = Object.fromEntries(
      Object.entries(value).filter(([key]) => !MANIFEST_METADATA.has(key)),
    );
    scanDependencyText(
      JSON.stringify(configuration),
      configurationReferences,
      undefined,
      used,
    );
  }

  for (const { relative, scriptFile } of configurationFiles) {
    const source = workspace.metadata.has(relative)
      ? workspace.metadata.get(relative)
      : await readEvidence(root, relative);
    if (source === undefined) continue;
    if (scriptFile) recordScript(source);
    else scanDependencyText(source, configurationReferences, undefined, used);
  }

  incompleteCount += budget.skipped;
  const unused = candidates.filter((name) => !used.has(name));
  for (const name of unused) {
    findings.push(
      finding(
        manifestRelative,
        "unused-dependency",
        `Package "${name}" is a review candidate: no reference was detected in scanned source, scripts, supported configuration, or nested package manifests. Dynamic, generated, and external references may be missed${incompleteCount ? "; some evidence could not be scanned" : ""}. Review before removal.`,
      ),
    );
  }
  if (!unused.length) return;
  if (dynamicCount && firstDynamic) {
    findings.push({
      ...finding(
        firstDynamic.filePath,
        "dynamic-dependency-reference",
        `Found ${dynamicCount} non-literal import, require, or module resolution call(s); unused dependency candidates may be used dynamically.`,
      ),
      line: firstDynamic.line,
      column: firstDynamic.column,
    });
  }
  if (incompleteCount || dynamicScripts) {
    findings.push(
      finding(
        manifestRelative,
        "dependency-audit-incomplete",
        `Unused dependency review has limited evidence: ${incompleteCount} unreadable, malformed, or size-limited input(s) and ${dynamicScripts} script(s) containing dynamic expressions. Review candidates manually.`,
      ),
    );
  }
}

async function addPackageFindings({
  workspace,
  uncertain,
  moduleUrls,
  manifest,
  lockfile,
  root,
  sourceFiles,
  projectFiles,
  findings,
}) {
  const manifestRelative = "package.json";
  const lockfileRelative = "package-lock.json";
  if (!manifest?.exists) {
    if (lockfile?.exists) {
      findings.push(
        finding(
          lockfileRelative,
          "lockfile-mismatch",
          "package-lock.json exists without a root package.json manifest.",
          "warning",
        ),
      );
    }
    return;
  }
  if (manifest.error || !isPlainObject(manifest.value)) {
    if (
      manifest?.error ||
      (manifest?.exists && !isPlainObject(manifest.value))
    ) {
      findings.push(
        finding(
          manifestRelative,
          "invalid-package-manifest",
          "package.json must contain a valid JSON object.",
          "warning",
        ),
      );
    }
    return;
  }

  const manifestValue = manifest.value;
  const dependencies = getDependencySections(manifestValue);
  const importFiles = new Map();
  const sourceReferences = new Set();
  let dynamicCount = 0;
  let firstDynamic;
  let incompleteSourceCount = 0;
  const sourceBudget = evidenceBudget();
  for (const relative of sourceFiles) {
    const absolute = path.join(root, relative);
    if (relative.split("/").includes(".cleanser-backups")) continue;
    const source = await sourceBudget.readEvidence(root, relative);
    if (source === undefined) continue;
    const evidence = collectExternalImports(source, absolute);
    for (const name of evidence.references) {
      if (dependencies.has(name)) sourceReferences.add(name);
    }
    for (const target of evidence.moduleUrls) {
      const file = path.posix.join(path.posix.dirname(relative), target);
      if (!file.startsWith("../")) moduleUrls.add(file);
    }
    if (evidence.dynamicCount) uncertain.add(workspace.owner(relative));
    dynamicCount += evidence.dynamicCount;
    if (!firstDynamic && evidence.firstDynamic) {
      firstDynamic = { filePath: relative, ...evidence.firstDynamic };
    }
    if (evidence.parseIncomplete) incompleteSourceCount++;
    for (const name of evidence.imports) {
      const files = importFiles.get(name) ?? [];
      files.push(relative);
      importFiles.set(name, files);
    }
  }

  incompleteSourceCount += sourceBudget.skipped;
  if (incompleteSourceCount) {
    findings.push(
      finding(
        manifestRelative,
        "package-source-incomplete",
        `Dependency and module analysis has incomplete evidence for ${incompleteSourceCount} unreadable, malformed, or size-limited source file(s).`,
      ),
    );
  }
  const declared = new Set(dependencies.keys());
  for (const [name, files] of importFiles) {
    const suppliedByEditorHost =
      name === "vscode" && typeof manifestValue.engines?.vscode === "string";
    if (
      declared.has(name) ||
      name === manifestValue.name ||
      suppliedByEditorHost
    ) {
      continue;
    }
    findings.push(
      finding(
        files.sort(compareText)[0],
        "missing-dependency",
        `External package "${name}" is imported but is not listed in package.json.`,
        "warning",
      ),
    );
  }

  for (const [name, entries] of dependencies) {
    if (entries.length > 1) {
      const versions = new Set(entries.map((entry) => entry.version));
      if (versions.size > 1) {
        findings.push(
          finding(
            manifestRelative,
            "dependency-version-conflict",
            `Package "${name}" has different declared version ranges in ${entries.map((entry) => entry.section).join(" and ")}; verify that they are compatible.`,
            "warning",
          ),
        );
      } else {
        findings.push(
          finding(
            manifestRelative,
            "duplicate-dependency",
            `Package "${name}" is repeated in ${entries.map((entry) => entry.section).join(" and ")}.`,
          ),
        );
      }
    }
  }

  await addUnusedDependencyCandidates({
    root,
    manifest: manifestValue,
    workspace,
    dependencies,
    lockfile,
    projectFiles,
    sourceReferences,
    firstDynamic,
    dynamicCount,
    incompleteSourceCount,
    findings,
  });

  if (!lockfile?.exists) return;
  if (lockfile.error || !isPlainObject(lockfile.value)) {
    findings.push(
      finding(
        lockfileRelative,
        "lockfile-mismatch",
        "package-lock.json must contain a valid JSON object.",
        "warning",
      ),
    );
    return;
  }

  const lockValue = lockfile.value;
  const mismatches = [];
  if (
    lockValue.name &&
    manifestValue.name &&
    lockValue.name !== manifestValue.name
  ) {
    mismatches.push("the package name");
  }
  if (
    lockValue.version &&
    manifestValue.version &&
    lockValue.version !== manifestValue.version
  ) {
    mismatches.push("the package version");
  }
  const lockedRoot = lockValue.packages?.[""];
  if (isPlainObject(lockedRoot)) {
    for (const sectionName of DEPENDENCY_SECTIONS) {
      const declaredSection = manifestValue[sectionName] ?? {};
      const lockedSection = lockedRoot[sectionName] ?? {};
      if (
        JSON.stringify(Object.entries(declaredSection).sort()) !==
        JSON.stringify(Object.entries(lockedSection).sort())
      ) {
        mismatches.push(sectionName);
      }
    }
  } else if (isPlainObject(lockValue.dependencies)) {
    for (const name of dependencies.keys()) {
      if (!Object.hasOwn(lockValue.dependencies, name)) {
        mismatches.push(`dependency ${name}`);
      }
    }
  }
  if (mismatches.length > 0) {
    findings.push(
      finding(
        lockfileRelative,
        "lockfile-mismatch",
        `Lockfile does not match package.json for ${[...new Set(mismatches)].join(", ")}.`,
        "warning",
      ),
    );
  }
}

function packageScriptEntrypointValues(scripts) {
  if (!isPlainObject(scripts)) return [];
  const values = [];
  const entrypointPattern =
    /(?:^|[;&|]\s*)(?:(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s+)*)?(?:node(?:\.exe)?|nodejs|tsx|ts-node|bun(?:\s+run)?|deno\s+run)\s+(?:--[A-Za-z][\w-]*(?:=[^\s;&|]+)?\s+)*(?:"([^"\r\n]+\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts))"|'([^'\r\n]+\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts))'|([^\s"'$*?<>;&|]+\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts)))(?=\s|$)/gi;
  for (const command of Object.values(scripts)) {
    if (typeof command !== "string") continue;
    // Every script is already a root, so recursive npm run chains terminate
    // without expansion. Only unwrap literal environment and shell wrappers.
    const script = command
      .replace(/^(?:bash|sh|zsh)\s+-c\s+(['"])(.*)\1$/, "$2")
      .replace(
        /(^|[;&|]\s*)(?:env|cross-env)\s+(?=[A-Za-z_][A-Za-z0-9_]*=)/g,
        "$1",
      );
    const pattern = new RegExp(
      entrypointPattern.source,
      entrypointPattern.flags,
    );
    for (const match of script.matchAll(pattern)) {
      const entrypoint = match[1] ?? match[2] ?? match[3];
      if (entrypoint) values.push(entrypoint);
    }
  }
  return values;
}

function packageEntrypointValues(manifest) {
  if (!isPlainObject(manifest)) return [];
  const values = [];
  for (const key of ["main", "module", "browser", "types", "typings"]) {
    if (typeof manifest[key] === "string") values.push(manifest[key]);
  }
  if (typeof manifest.bin === "string") values.push(manifest.bin);
  else if (isPlainObject(manifest.bin)) {
    values.push(
      ...Object.values(manifest.bin).filter(
        (value) => typeof value === "string",
      ),
    );
  }

  function addExportPaths(value) {
    if (typeof value === "string") {
      if (!value.includes("*") && value.startsWith(".")) values.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const nested of value) addExportPaths(nested);
      return;
    }
    if (isPlainObject(value)) {
      for (const nested of Object.values(value)) addExportPaths(nested);
    }
  }

  addExportPaths(manifest.exports);
  // Package-private imports aliases may be loaded by reachable code even
  // though the relative dependency graph cannot resolve the #specifier.
  addExportPaths(manifest.imports);
  if (isPlainObject(manifest.browser)) addExportPaths(manifest.browser);
  if (
    [manifest.exports, manifest.imports, manifest.browser].some((value) =>
      JSON.stringify(value ?? {}).includes("*"),
    )
  )
    values.push("*");
  values.push(...packageScriptEntrypointValues(manifest.scripts));
  return [...new Set(values)];
}

function resolvePackageEntrypoint(value, graphNodes) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const normalized = path.posix
    .normalize(value.replace(/\\/g, "/"))
    .replace(/^\.\//, "");
  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    path.posix.isAbsolute(normalized) ||
    normalized.includes("*")
  ) {
    return undefined;
  }

  const extension = path.posix.extname(normalized).toLowerCase();
  const extensions = [
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
  ];
  const candidates = extension
    ? [
        normalized,
        ...(extension === ".js" ? [normalized.slice(0, -3) + ".ts"] : []),
        ...(extension === ".mjs" ? [normalized.slice(0, -4) + ".mts"] : []),
        ...(extension === ".cjs" ? [normalized.slice(0, -4) + ".cts"] : []),
      ]
    : [
        normalized,
        ...extensions.map((item) => `${normalized}${item}`),
        ...extensions.map((item) => `${normalized}/index${item}`),
      ];
  return candidates.find((candidate) => graphNodes.has(candidate));
}

async function addUnusedModuleCandidates({
  root,
  workspace,
  findings,
  testFiles,
  uncertain,
  moduleUrls,
  excludeDirectories = [],
}) {
  if (findings.some((item) => item.ruleId === "package-source-incomplete"))
    return;
  const roots = new Map();
  for (const [dir, manifest] of workspace.packages) {
    if (!manifest) continue;
    if (
      Object.values(manifest.scripts ?? {}).some(
        (command) =>
          typeof command === "string" && /\$|%[a-z_]+%/i.test(command),
      )
    )
      uncertain.add(dir);
    const values = packageEntrypointValues(manifest);
    if (values.length) roots.set(dir, values);
  }
  if (!roots.size) return;
  const graph = await buildDependencyGraph({
    root,
    config: {
      ...AUDIT_GRAPH_CONFIG,
      files: {
        ...AUDIT_GRAPH_CONFIG.files,
        exclude: [
          ...AUDIT_GRAPH_CONFIG.files.exclude,
          ...excludeDirectories.map((dir) => dir + "/**"),
        ],
      },
    },
  });
  const nodes = new Set(graph.nodes),
    pending = [],
    eligible = new Set();
  for (const [dir, values] of roots) {
    const entrypoints = values.map((value) => {
      if (path.win32.isAbsolute(value) || value.split(/[\\/]/).includes(".."))
        return;
      const resolved = resolvePackageEntrypoint(
        path.posix.join(dir, value),
        nodes,
      );
      if (resolved && workspace.owner(resolved) === dir) return resolved;
    });
    if (entrypoints.every(Boolean)) {
      eligible.add(dir);
      for (const entry of entrypoints) pending.push(entry);
    }
  }
  const tests = new Set(testFiles);
  const adjacency = new Map();
  for (const file of graph.nodes) {
    adjacency.set(file, []);
    const local = path.posix.relative(workspace.owner(file), file);
    if (
      !eligible.has(workspace.owner(file)) ||
      tests.has(file) ||
      moduleUrls.has(file) ||
      /(?:^|\/)(?:__tests__|tests?|specs?|__generated__|generated|dist|build|coverage|out|target|\.next|\.nuxt)(?:\/|$)|\.(?:generated|gen|d|config|setup)\.[cm]?[jt]sx?$/i.test(
        local,
      ) ||
      /^(?:src\/)?(?:(?:pages|routes|api)\/|app\/(?:.*\/)?(?:page|layout|route|error|loading|template|not-found|default)\.|(?:middleware|instrumentation|main|server|index)\.)/i.test(
        local,
      )
    )
      pending.push(file);
  }
  for (const edge of graph.edges) {
    if (edge.targetPath) adjacency.get(edge.sourcePath).push(edge.targetPath);
    else uncertain.add(workspace.owner(edge.sourcePath));
  }
  const reachable = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (reachable.has(current)) continue;
    reachable.add(current);
    for (const next of adjacency.get(current)) pending.push(next);
  }
  for (const filePath of graph.nodes) {
    if (reachable.has(filePath)) continue;
    const dir = workspace.owner(filePath);
    const limited = uncertain.has(dir) || workspace.incomplete > 0;
    findings.push({
      ...finding(
        filePath,
        "unused-module-candidate",
        "No local import path from the declared package entrypoints reaches this module. Dynamic imports, framework conventions, and direct script use may not be detected; review before removal." +
          (limited
            ? " Dynamic or incomplete references reduce confidence."
            : ""),
      ),
      confidence: limited ? "low" : "static",
      packageRoot: dir,
    });
  }
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

function isTemporaryFile(name) {
  return (
    /\.(?:tmp|temp|swp|swo)$/i.test(name) ||
    /^\.#/.test(name) ||
    /^~\$/.test(name)
  );
}

function isBackupFile(name, relative) {
  return (
    relative.startsWith(".cleanser-backups/") ||
    relative.startsWith(".cleanser-history/") ||
    relative.startsWith(".cleanser-journal/") ||
    /\.(?:bak|backup|old|orig)$/i.test(name) ||
    /~$/.test(name)
  );
}

async function addUnusedAssetCandidates({
  root,
  assets,
  referenceFiles,
  referenceScanComplete,
  findings,
}) {
  if (
    assets.length === 0 ||
    !referenceScanComplete ||
    assets.length * referenceFiles.length > MAX_ASSET_REFERENCE_COMPARISONS
  ) {
    return;
  }

  const referenceSources = [];
  for (const filePath of referenceFiles) {
    if (!(await isSafeProjectFile(root, filePath))) continue;
    try {
      const source = await fs.readFile(path.join(root, filePath), "utf8");
      referenceSources.push({
        filePath,
        source: source.toLowerCase(),
      });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  const basenameCounts = new Map();
  for (const filePath of assets) {
    const basename = path.posix.basename(filePath).toLowerCase();
    basenameCounts.set(basename, (basenameCounts.get(basename) ?? 0) + 1);
  }

  for (const filePath of assets) {
    const normalized = filePath.toLowerCase();
    const baseCandidates = new Set([normalized, `./${normalized}`]);
    if (normalized.startsWith("public/")) {
      baseCandidates.add(normalized.slice("public/".length));
      baseCandidates.add(`/${normalized.slice("public/".length)}`);
    }
    if (normalized.startsWith("static/")) {
      baseCandidates.add(normalized.slice("static/".length));
      baseCandidates.add(`/${normalized.slice("static/".length)}`);
    }
    const basename = path.posix.basename(normalized);
    if (basenameCounts.get(basename) === 1) baseCandidates.add(basename);
    let referenced = false;
    for (const reference of referenceSources) {
      const relative = path.posix.relative(
        path.posix.dirname(reference.filePath),
        normalized,
      );
      const candidates = new Set(baseCandidates);
      candidates.add(relative);
      candidates.add(`./${relative}`);
      if (
        [...candidates].some(
          (candidate) => candidate && reference.source.includes(candidate),
        )
      ) {
        referenced = true;
        break;
      }
    }
    if (!referenced) {
      findings.push(
        finding(
          filePath,
          "unused-asset-candidate",
          "No static reference to this asset was found in scanned text files; dynamic paths, generated manifests, and external consumers may still use it.",
        ),
      );
    }
  }
}

async function addOrphanedConfigurationCandidates({
  root,
  workspace,
  sourceFiles,
  projectFiles,
  findings,
}) {
  if (workspace.incomplete) return;
  const scripts = [],
    tools = new Set();
  for (const value of workspace.packages.values()) {
    for (const name of getDependencySections(value).keys()) tools.add(name);
    for (const command of Object.values(value?.scripts ?? {}))
      if (typeof command === "string") scripts.push(command);
  }
  const commands = scripts.join("\n");
  const configs = [...workspace.configData.keys()];
  const allConfigs = projectFiles.filter((f) =>
    /^(?:(?:eslint|babel|webpack|vite|vitest|jest)\.config\.[\w]+|\.(?:eslint|babel)rc(?:\.[\w]+)?)$/i.test(
      path.posix.basename(f),
    ),
  );
  // A mentioned name, inherited config or shared tool is enough to withhold a finding.
  const families = [
    [
      /^tsconfig(?:\..+)?\.json$/i,
      ["typescript", "ts-node", "tsx", "vue-tsc"],
      /\b(?:tsc|vue-tsc|ts-node|tsx)\b/i,
      /\.[cm]?tsx?$/i,
    ],
    [/^jsconfig\.json$/i, [], /jsconfig\.json/i, /\.[cm]?jsx?$/i],
    [
      /^(?:eslint\.|\.eslintrc)/i,
      ["eslint"],
      /\beslint\b/i,
      /\.[cm]?[jt]sx?$/i,
    ],
    [
      /^(?:babel\.|\.babelrc)/i,
      ["@babel/core", "babel-core"],
      /\bbabel\b/i,
      /\.[cm]?[jt]sx?$/i,
    ],
    [
      /^(?:vite|vitest|jest|webpack)\./i,
      ["vite", "vitest", "jest", "webpack"],
      /\b(?:vite|vitest|jest|webpack)\b/i,
      /\.[cm]?[jt]sx?$/i,
    ],
  ];
  const sources = sourceFiles.filter(
    (file) =>
      !file.split("/").includes(".cleanser-backups") &&
      !CONFIGURATION_FILE.test(path.posix.basename(file)) &&
      !DEPENDENCY_CONFIGURATION_FILE.test(path.posix.basename(file)),
  );
  const framework = projectFiles.some((file) =>
    /\.(?:vue|astro|svelte)$|(?:^|\/)(?:angular\.json|next\.config\.|nuxt\.config\.)/i.test(
      file,
    ),
  );
  if (framework) return;
  const installed = new Map();
  for (const file of [...configs, ...allConfigs]) {
    if (file.split("/").includes(".cleanser-backups")) continue;
    const name = path.posix.basename(file),
      dir = path.posix.dirname(file);
    const family = families.find(([pattern]) => pattern.test(name));
    if (
      !family ||
      workspace.inherited.has(file) ||
      commands.includes(name) ||
      family[2].test(commands)
    )
      continue;
    if (/(?:^|[-.])(base|shared|preset)(?:[-.]|$)/i.test(name)) continue;
    const value = workspace.configData.get(file);
    if (
      value?.extends ||
      value?.references?.length ||
      value?.files?.length ||
      value?.include?.length ||
      value?.compilerOptions?.plugins?.length
    )
      continue;
    const js =
      value?.compilerOptions?.allowJs === true ||
      value?.compilerOptions?.checkJs === true;
    if (
      sources.some(
        (f) =>
          (dir === "." || f.startsWith(dir + "/")) &&
          (family[3].test(f) || (js && /\.[cm]?jsx?$/i.test(f))),
      )
    )
      continue;
    if (family[1].some((tool) => tools.has(tool))) continue;
    let present = false;
    for (const tool of family[1]) {
      for (const base of new Set([".", workspace.owner(file)])) {
        const target = path.posix.join(base, "node_modules", tool);
        if (!installed.has(target)) {
          let current = root,
            exists = true;
          for (const segment of target.split("/")) {
            current = path.join(current, segment);
            const stat = await fs.lstat(current).catch((error) => {
              if (error.code !== "ENOENT") throw error;
            });
            if (!stat) {
              exists = false;
              break;
            }
            // A link may supply the tool, but its target must never be traversed.
            if (stat.isSymbolicLink()) break;
          }
          installed.set(target, exists);
        }
        if (installed.get(target)) present = true;
      }
    }
    if (present) continue;
    // Only consider simple data files. Executable settings may have side effects.
    if (!value) {
      if (/\.[cm]?[jt]s$/i.test(name)) continue;
      const loaded = await readJsonFile(path.join(root, file));
      if (
        !isPlainObject(loaded.value) ||
        loaded.value.extends ||
        loaded.value.plugins ||
        loaded.value.overrides ||
        loaded.value.presets
      )
        continue;
    }
    findings.push(
      finding(
        file,
        "orphaned-configuration-candidate",
        "No matching sources, tool installation, script or supported project reference was detected. External and editor-only consumers may still need this configuration.",
      ),
    );
  }
}

function isIgnoredByGitignore(patterns, directory) {
  return patterns.some((pattern) => {
    const normalized = pattern.trim().replace(/^\//, "").replace(/\/$/, "");
    return (
      normalized === directory ||
      normalized === `${directory}/**` ||
      normalized === `**/${directory}` ||
      normalized === `**/${directory}/**`
    );
  });
}

async function existsAsDirectory(root, name) {
  try {
    const stats = await fs.lstat(path.join(root, name));
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function auditProject({
  root = process.cwd(),
  checkLink,
  excludeDirectories = [],
} = {}) {
  if (
    !Array.isArray(excludeDirectories) ||
    excludeDirectories.some(
      (dir) =>
        typeof dir !== "string" ||
        !dir ||
        !/^[A-Za-z0-9_@./ -]+$/.test(dir) ||
        path.posix.isAbsolute(dir) ||
        dir.split("/").includes(".."),
    )
  )
    throw new Error("Expected literal project-relative excluded directories.");
  const excluded = new Set(excludeDirectories);
  const absoluteRoot = path.resolve(root);
  const rootStats = await fs.stat(absoluteRoot).catch((error) => {
    throw new Error(
      `Could not access project root "${absoluteRoot}": ${error.message}`,
    );
  });
  if (!rootStats.isDirectory()) {
    throw new Error(`Project root is not a directory: "${absoluteRoot}".`);
  }

  const findings = [];
  const configurationGroups = new Map();
  const fileContentGroups = new Map();
  const markdownFiles = [];
  const sourceFiles = [];
  const testFiles = [];
  const assets = [];
  const projectFiles = [];
  const assetReferenceFiles = [];
  let assetReferenceBytes = 0;
  let assetReferenceScanComplete = true;
  const summary = {
    fileCount: 0,
    directoryCount: 0,
    totalBytes: 0,
    extensions: {},
  };

  async function visit(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      throw new Error(
        `Could not read directory "${relativePath(absoluteRoot, directory)}": ${error.message}`,
        { cause: error },
      );
    }
    entries.sort((left, right) => compareText(left.name, right.name));
    const directoryRelative = relativePath(absoluteRoot, directory);
    if (directoryRelative !== "." && entries.length === 0) {
      findings.push(
        finding(
          directoryRelative,
          "empty-directory",
          "Directory contains no entries.",
        ),
      );
    }

    for (const entry of entries) {
      const absolutePath = path.join(directory, entry.name);
      const fileRelative = relativePath(absoluteRoot, absolutePath);
      if (entry.isSymbolicLink() || excluded.has(fileRelative)) continue;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        summary.directoryCount++;
        if (BUILD_DIRECTORIES.has(entry.name)) {
          findings.push(
            finding(
              fileRelative,
              "build-artifact",
              "Directory name matches a common generated build output.",
            ),
          );
          continue;
        }
        await visit(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;

      const stats = await fs.stat(absolutePath);
      projectFiles.push(fileRelative);
      summary.fileCount++;
      summary.totalBytes += stats.size;
      const extension =
        path.extname(entry.name).toLowerCase() || "[no extension]";
      summary.extensions[extension] = (summary.extensions[extension] ?? 0) + 1;
      if (extension === ".md") markdownFiles.push(fileRelative);
      if (SOURCE_EXTENSIONS.has(extension)) sourceFiles.push(fileRelative);
      if (
        SOURCE_EXTENSIONS.has(extension) &&
        TEST_FILE_PATTERN.test(fileRelative)
      ) {
        testFiles.push(fileRelative);
      }
      if (ASSET_EXTENSIONS.has(extension)) assets.push(fileRelative);
      if (
        ASSET_REFERENCE_EXTENSIONS.has(extension) &&
        entry.name.toLowerCase() !== "package-lock.json"
      ) {
        if (
          stats.size > MAX_REFERENCE_SOURCE_BYTES ||
          assetReferenceBytes + stats.size > MAX_TOTAL_REFERENCE_SOURCE_BYTES ||
          assetReferenceFiles.length >= MAX_REFERENCE_FILE_COUNT
        ) {
          assetReferenceScanComplete = false;
        } else {
          assetReferenceFiles.push(fileRelative);
          assetReferenceBytes += stats.size;
        }
      }

      if (stats.size === 0) {
        findings.push(
          finding(fileRelative, "empty-file", "File has no content."),
        );
      }
      if (isTemporaryFile(entry.name)) {
        findings.push(
          finding(
            fileRelative,
            "temporary-file",
            "File name matches a common editor or temporary-file pattern.",
          ),
        );
      }
      if (isBackupFile(entry.name, fileRelative)) {
        findings.push(
          finding(
            fileRelative,
            "backup-file",
            "File appears to be a backup copy.",
          ),
        );
      }
      if (extension === ".log") {
        findings.push(
          finding(
            fileRelative,
            "log-file",
            "Log file is present in the project tree.",
          ),
        );
      }
      const isConfigurationFile = CONFIGURATION_FILE.test(entry.name);
      if (stats.size > 0 || isConfigurationFile) {
        const digest = await hashFile(absolutePath);
        if (isConfigurationFile) {
          const groupKey = `${entry.name.toLowerCase()}\0${digest}`;
          const group = configurationGroups.get(groupKey) ?? [];
          group.push(fileRelative);
          configurationGroups.set(groupKey, group);
        }
        if (stats.size > 0) {
          const groupKey = `${extension}\0${stats.size}\0${digest}`;
          const group = fileContentGroups.get(groupKey) ?? [];
          group.push(fileRelative);
          fileContentGroups.set(groupKey, group);
        }
      }
    }
  }

  await visit(absoluteRoot);

  const frameworks = await detectProjectFrameworks({
    root: absoluteRoot,
    files: projectFiles,
  });
  summary.frameworkCount = frameworks.length;
  for (const framework of frameworks) {
    findings.push(
      finding(
        framework.filePath,
        "framework-detected",
        `Detected likely ${framework.name} project metadata; see bounded framework inspection for supporting source and configuration evidence.`,
      ),
    );
  }

  const frameworkAnalysis = await analyzeProjectFrameworks({
    root: absoluteRoot,
    files: projectFiles,
    frameworks,
  });
  const { findings: frameworkFindings, ...frameworkSummary } =
    frameworkAnalysis;
  summary.frameworkAnalysis = frameworkSummary;
  findings.push(...frameworkFindings);

  const manifest = await readJsonFile(path.join(absoluteRoot, "package.json"));
  const workspace = await workspaceEvidence(
    absoluteRoot,
    projectFiles,
    manifest.value,
  );
  const uncertain = new Set();
  const moduleUrls = new Set();
  for (const file of sourceFiles) {
    if (
      !TEST_FILE_PATTERN.test(file) &&
      workspace.patterns.some((pattern) => matchesPattern(file, pattern))
    )
      testFiles.push(file);
  }
  const testBudget = evidenceBudget();
  for (const filePath of testFiles) {
    const absolutePath = path.join(absoluteRoot, filePath);
    if (!(await isSafeProjectFile(absoluteRoot, filePath))) continue;
    const source = await testBudget.readEvidence(absoluteRoot, filePath);
    if (
      source !== undefined &&
      !containsRecognizedTestCall(source, absolutePath)
    ) {
      findings.push(
        finding(
          filePath,
          "test-file-without-tests",
          "File matches a common test naming pattern but contains no recognized test or suite calls; dynamic registration may not be detected.",
        ),
      );
    }
  }

  await addPackageFindings({
    workspace,
    uncertain,
    moduleUrls,
    manifest,
    lockfile: await readJsonFile(path.join(absoluteRoot, "package-lock.json")),
    root: absoluteRoot,
    sourceFiles,
    projectFiles,
    findings,
  });
  await addUnusedModuleCandidates({
    root: absoluteRoot,
    workspace,
    uncertain,
    moduleUrls,
    excludeDirectories,
    testFiles,
    findings,
  });
  await addUnusedAssetCandidates({
    root: absoluteRoot,
    assets,
    referenceFiles: assetReferenceFiles,
    referenceScanComplete: assetReferenceScanComplete,
    findings,
  });
  await addOrphanedConfigurationCandidates({
    workspace,
    projectFiles,
    root: absoluteRoot,
    sourceFiles,
    findings,
  });

  const documentation = await auditMarkdownDocuments({
    root: absoluteRoot,
    files: markdownFiles,
    checkLink,
  });
  findings.push(...documentation.findings);
  summary.documentation = documentation.summary;

  for (const files of configurationGroups.values()) {
    if (files.length < 2) continue;
    files.sort(compareText);
    for (const file of files.slice(1)) {
      findings.push(
        finding(
          file,
          "duplicate-configuration",
          `Configuration content duplicates ${files[0]}.`,
        ),
      );
    }
  }

  for (const files of fileContentGroups.values()) {
    if (files.length < 2) continue;
    files.sort(compareText);
    for (const file of files.slice(1)) {
      findings.push(
        finding(
          file,
          "duplicate-file",
          `File content exactly matches ${files[0]}.`,
        ),
      );
    }
  }

  const gitignorePath = path.join(absoluteRoot, ".gitignore");
  const ignorePatterns = (await isSafeProjectFile(absoluteRoot, gitignorePath))
    ? await fs
        .readFile(gitignorePath, "utf8")
        .then((source) =>
          source
            .split(/\r?\n/)
            .filter((line) => line.trim() && !line.trim().startsWith("#")),
        )
        .catch((error) => {
          if (error.code === "ENOENT") return [];
          throw error;
        })
    : [];
  for (const directory of REQUIRED_IGNORE_ENTRIES) {
    if (
      (await existsAsDirectory(absoluteRoot, directory)) &&
      !isIgnoredByGitignore(ignorePatterns, directory)
    ) {
      findings.push(
        finding(
          ".gitignore",
          "missing-gitignore-entry",
          `Add an ignore pattern for the existing ${directory}/ directory.`,
        ),
      );
    }
  }

  summary.extensions = Object.fromEntries(
    Object.entries(summary.extensions).sort(([left], [right]) =>
      compareText(left, right),
    ),
  );
  findings.sort(
    (left, right) =>
      compareText(left.filePath, right.filePath) ||
      compareText(left.ruleId, right.ruleId),
  );

  return { summary, findings };
}
