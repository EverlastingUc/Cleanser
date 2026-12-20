import crypto from "node:crypto";
import { builtinModules } from "node:module";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import YAML from "yaml";
import { isSafeProjectFile } from "./cleaner.js";
import { auditMarkdownDocuments } from "./documentation-audit.js";
import { buildDependencyGraph } from "./dependency-graph.js";
import { detectProjectFrameworks } from "./framework-detection.js";

const SKIPPED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  ".cleanser-history",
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
  /(?:^|\/)(?:__tests__\/.*|.*\.(?:test|spec)\.[cm]?[jt]sx?)$/i;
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

  function visit(node) {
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
        } else recordDynamic(node);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return {
    imports,
    references,
    dynamicCount,
    firstDynamic,
    parseIncomplete: sourceFile.parseDiagnostics.length > 0,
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
  let found = false;
  function visit(node) {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      if (ts.isIdentifier(expression) && TEST_CALL_NAMES.has(expression.text)) {
        found = true;
        return;
      }
      if (
        ts.isPropertyAccessExpression(expression) &&
        (TEST_CALL_NAMES.has(expression.name.text) ||
          (ts.isIdentifier(expression.expression) &&
            TEST_CALL_NAMES.has(expression.expression.text)))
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

  const nestedManifests = [];
  const configurationFiles = [];
  for (const relative of projectFiles) {
    // Do not treat stored backups as current dependency usage.
    if (relative.split("/").includes(".cleanser-backups")) continue;
    const basename = path.posix.basename(relative);
    for (const [pattern, names] of IMPLICIT_TOOL_REFERENCES) {
      if (pattern.test(basename)) for (const name of names) used.add(name);
    }
    if (relative !== manifestRelative && basename === "package.json") {
      const source = await readEvidence(root, relative);
      if (source === undefined) continue;
      try {
        const value = JSON.parse(source);
        if (isPlainObject(value)) nestedManifests.push(value);
        else incompleteCount++;
      } catch {
        incompleteCount++;
      }
    } else {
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
    const source = await readEvidence(root, relative);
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
    const pattern = new RegExp(
      entrypointPattern.source,
      entrypointPattern.flags,
    );
    for (const match of command.matchAll(pattern)) {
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

async function addUnusedModuleCandidates({ root, manifest, findings }) {
  const entrypointValues = packageEntrypointValues(manifest);
  if (entrypointValues.length === 0) return;

  const graph = await buildDependencyGraph({
    root,
    config: AUDIT_GRAPH_CONFIG,
  });
  const graphNodes = new Set(graph.nodes);
  const entrypoints = entrypointValues.map((value) =>
    resolvePackageEntrypoint(value, graphNodes),
  );
  if (entrypoints.length === 0 || entrypoints.some((item) => !item)) return;

  const reachable = new Set();
  const pending = [...entrypoints];
  const adjacency = new Map(graph.nodes.map((node) => [node, []]));
  for (const edge of graph.edges) {
    if (edge.targetPath) adjacency.get(edge.sourcePath)?.push(edge.targetPath);
  }
  while (pending.length > 0) {
    const current = pending.pop();
    if (reachable.has(current)) continue;
    reachable.add(current);
    pending.push(...(adjacency.get(current) ?? []));
  }

  const testFilePattern = /(?:^|[./_-])(?:test|spec)(?:[./_-]|$)/i;
  for (const filePath of graph.nodes) {
    if (reachable.has(filePath) || testFilePattern.test(filePath)) continue;
    findings.push(
      finding(
        filePath,
        "unused-module-candidate",
        "No local import path from the declared package entrypoints reaches this module. Dynamic imports, framework conventions, and direct script use may not be detected; review before removal.",
      ),
    );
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
  configurationFiles,
  sourceFiles,
  manifest,
  findings,
}) {
  const rootConfigurationNames = new Set(
    configurationFiles.filter((filePath) => !filePath.includes("/")),
  );
  if (rootConfigurationNames.size === 0) return;

  const sourceExtensions = new Set(
    sourceFiles.map((filePath) => path.posix.extname(filePath).toLowerCase()),
  );
  const hasTypeScriptSources = [".ts", ".tsx", ".mts", ".cts"].some(
    (extension) => sourceExtensions.has(extension),
  );
  const hasJavaScriptSources = [".js", ".jsx", ".mjs", ".cjs"].some(
    (extension) => sourceExtensions.has(extension),
  );
  const scripts = Object.values(manifest?.scripts ?? {})
    .filter((script) => typeof script === "string")
    .join("\n");
  const declaredDependencies = getDependencySections(manifest);
  const usesTypeScriptTool =
    /\b(?:tsc|vue-tsc|ts-node|tsx)\b|tsconfig\.json/i.test(scripts) ||
    ["typescript", "vue-tsc", "ts-node", "tsx"].some((name) =>
      declaredDependencies.has(name),
    );

  if (rootConfigurationNames.has("tsconfig.json") && !usesTypeScriptTool) {
    const config = await readJsonFile(path.join(root, "tsconfig.json"));
    const referencedProjects = config.value?.references;
    const coversJavaScript =
      config.value?.compilerOptions?.allowJs === true ||
      config.value?.compilerOptions?.checkJs === true;
    if (
      !config.error &&
      config.exists &&
      !hasTypeScriptSources &&
      !(coversJavaScript && hasJavaScriptSources) &&
      (!Array.isArray(referencedProjects) || referencedProjects.length === 0)
    ) {
      findings.push(
        finding(
          "tsconfig.json",
          "orphaned-configuration-candidate",
          "No matching TypeScript sources, declared TypeScript tooling, or project references were found; editor-only, generated, and external-tool usage may still depend on this config.",
        ),
      );
    }
  }

  if (
    rootConfigurationNames.has("jsconfig.json") &&
    !hasJavaScriptSources &&
    !/jsconfig\.json/i.test(scripts)
  ) {
    const config = await readJsonFile(path.join(root, "jsconfig.json"));
    if (!config.error && config.exists) {
      findings.push(
        finding(
          "jsconfig.json",
          "orphaned-configuration-candidate",
          "No JavaScript sources or package script references were found; editor-only, generated, and external-tool usage may still depend on this config.",
        ),
      );
    }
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

export async function auditProject({ root = process.cwd() } = {}) {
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
  const configurationFiles = [];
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
      if (entry.isSymbolicLink()) continue;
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
      if (isConfigurationFile) configurationFiles.push(fileRelative);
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
        `Detected likely ${framework.name} project metadata; this audit does not validate framework-specific source conventions.`,
      ),
    );
  }

  for (const filePath of testFiles) {
    const absolutePath = path.join(absoluteRoot, filePath);
    if (!(await isSafeProjectFile(absoluteRoot, filePath))) continue;
    const source = await fs.readFile(absolutePath, "utf8");
    if (!containsRecognizedTestCall(source, absolutePath)) {
      findings.push(
        finding(
          filePath,
          "test-file-without-tests",
          "File matches a common test naming pattern but contains no recognized test or suite calls; dynamic registration may not be detected.",
        ),
      );
    }
  }

  const manifest = await readJsonFile(path.join(absoluteRoot, "package.json"));
  await addPackageFindings({
    manifest,
    lockfile: await readJsonFile(path.join(absoluteRoot, "package-lock.json")),
    root: absoluteRoot,
    sourceFiles,
    projectFiles,
    findings,
  });
  await addUnusedModuleCandidates({
    root: absoluteRoot,
    manifest: manifest.value,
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
    root: absoluteRoot,
    configurationFiles,
    sourceFiles,
    manifest: manifest.value,
    findings,
  });

  const documentation = await auditMarkdownDocuments({
    root: absoluteRoot,
    files: markdownFiles,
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
  const ignorePatterns = await fs
    .readFile(gitignorePath, "utf8")
    .then((source) =>
      source
        .split(/\r?\n/)
        .filter((line) => line.trim() && !line.trim().startsWith("#")),
    )
    .catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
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
