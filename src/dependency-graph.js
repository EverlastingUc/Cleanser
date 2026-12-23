import { parseSyntax } from "./ast-cache.js";
import { createHash } from "node:crypto";
import { readCachedText } from "./file-cache.js";
import {
  readReferenceCache,
  writeReferenceCache,
} from "./persistent-analysis-cache.js";
import { createScanBudget } from "./scan-budget.js";
import path from "node:path";
import ts from "typescript";
import { collectProjectFiles, isSafeProjectFile } from "./cleaner.js";

const CODE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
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

function addReference(node, sourceFile, references) {
  if (!node || !ts.isStringLiteralLike(node)) return;
  references.push({
    specifier: node.text,
    start: node.getStart(sourceFile),
    end: node.getEnd(),
    line:
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1,
    column:
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
        .character + 1,
  });
}

function collectReferences(sourceFile) {
  const references = [];

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier
    ) {
      addReference(node.moduleSpecifier, sourceFile, references);
    } else if (ts.isExternalModuleReference(node)) {
      addReference(node.expression, sourceFile, references);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      addReference(node.argument.literal, sourceFile, references);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      addReference(node.arguments[0], sourceFile, references);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return references.sort(
    (left, right) =>
      left.start - right.start || compareText(left.specifier, right.specifier),
  );
}

function resolveLocalImport(root, sourceFile, specifier, projectFiles) {
  if (!specifier.startsWith(".")) return undefined;

  const target = path.resolve(path.dirname(sourceFile), specifier);
  const rootRelative = path.relative(root, target);
  if (
    rootRelative === ".." ||
    rootRelative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rootRelative)
  ) {
    return undefined;
  }

  const candidates = [target];
  const extension = path.extname(target).toLowerCase();
  const replacementExtensions = {
    ".js": [".ts", ".tsx", ".d.ts"],
    ".jsx": [".tsx", ".ts"],
    ".mjs": [".mts"],
    ".cjs": [".cts"],
  };
  for (const replacement of replacementExtensions[extension] ?? []) {
    candidates.push(target.slice(0, -extension.length) + replacement);
  }

  if (!extension) {
    for (const candidateExtension of CODE_EXTENSIONS) {
      candidates.push(`${target}${candidateExtension}`);
      candidates.push(path.join(target, `index${candidateExtension}`));
    }
  }

  return candidates.find((candidate) =>
    projectFiles.has(path.resolve(candidate)),
  );
}

function findCycles(nodes, edges) {
  const adjacency = new Map(nodes.map((node) => [node, []]));
  for (const edge of edges) {
    if (edge.targetPath) adjacency.get(edge.sourcePath).push(edge.targetPath);
  }
  for (const targets of adjacency.values()) targets.sort(compareText);

  let nextIndex = 0;
  const indexes = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];

  // Iterative Tarjan traversal avoids stack overflow on long import chains.
  for (const node of nodes) {
    if (indexes.has(node)) continue;
    const frames = [];
    function enter(value) {
      indexes.set(value, nextIndex);
      lowLinks.set(value, nextIndex++);
      stack.push(value);
      onStack.add(value);
      frames.push({ node: value, index: 0 });
    }
    enter(node);
    while (frames.length) {
      const frame = frames.at(-1),
        current = frame.node,
        targets = adjacency.get(current);
      if (frame.index < targets.length) {
        const target = targets[frame.index++];
        if (!indexes.has(target)) enter(target);
        else if (onStack.has(target))
          lowLinks.set(
            current,
            Math.min(lowLinks.get(current), indexes.get(target)),
          );
        continue;
      }
      frames.pop();
      if (frames.length) {
        const parent = frames.at(-1).node;
        lowLinks.set(
          parent,
          Math.min(lowLinks.get(parent), lowLinks.get(current)),
        );
      }
      if (lowLinks.get(current) === indexes.get(current)) {
        const component = [];
        let item;
        do {
          item = stack.pop();
          onStack.delete(item);
          component.push(item);
        } while (item !== current);
        if (component.length > 1 || adjacency.get(current).includes(current))
          components.push(component.sort(compareText));
      }
    }
  }
  return components.sort((left, right) => compareText(left[0], right[0]));
}

export async function buildDependencyGraph({
  root = process.cwd(),
  config,
  sourceOverrides,
  discoveredFiles,
  cache = false,
  budget,
} = {}) {
  if (!config || typeof config !== "object") {
    throw new TypeError("A Cleanser configuration object is required.");
  }

  budget ??= createScanBudget(config);
  const absoluteRoot = path.resolve(root);
  const candidates = (
    discoveredFiles ??
    (await collectProjectFiles(absoluteRoot, config, {
      onDiscover: (n) => budget.discover(n),
    }))
  )
    .filter((filePath) =>
      CODE_EXTENSIONS.has(path.extname(filePath).toLowerCase()),
    )
    .sort(compareText);
  const files = [];
  for (const filePath of candidates) {
    if (await isSafeProjectFile(absoluteRoot, filePath)) files.push(filePath);
  }
  const projectFiles = new Set(files.map((filePath) => path.resolve(filePath)));
  const nodes = files.map((filePath) =>
    path.relative(absoluteRoot, filePath).split(path.sep).join("/"),
  );
  const edges = [];
  const brokenImports = [];

  const cached = cache ? await readReferenceCache(absoluteRoot) : undefined;
  const previous = new Map(
    (cached ?? [])
      .filter((e) => e && typeof e.path === "string")
      .map((e) => [e.path, e]),
  );
  const next = [];
  let rebuilt = false;
  for (const filePath of files) {
    const override = sourceOverrides?.get(filePath);
    await budget.beforeRead(filePath, override);
    const source = override ?? (await readCachedText(filePath));
    budget.afterRead(filePath, source);
    const sourcePath = path
      .relative(absoluteRoot, filePath)
      .split(path.sep)
      .join("/");

    const digest = cache
      ? createHash("sha256").update(source).digest("hex")
      : undefined;
    const entry = previous.get(sourcePath);
    const valid =
      entry &&
      entry.digest === digest &&
      Array.isArray(entry.references) &&
      entry.references.every(
        (ref) =>
          ref &&
          typeof ref.specifier === "string" &&
          Number.isSafeInteger(ref.start) &&
          Number.isSafeInteger(ref.end) &&
          ref.start >= 0 &&
          ref.end >= ref.start &&
          ref.end <= source.length &&
          Number.isSafeInteger(ref.line) &&
          Number.isSafeInteger(ref.column),
      );
    if (!valid) rebuilt = true;
    const references = valid
      ? entry.references
      : collectReferences(parseSyntax(filePath, source, scriptKind(filePath)));
    if (cache) next.push({ path: sourcePath, digest, references });
    for (const reference of references) {
      if (!reference.specifier.startsWith(".")) continue;
      const targetFile = resolveLocalImport(
        absoluteRoot,
        filePath,
        reference.specifier,
        projectFiles,
      );
      const targetPath = targetFile
        ? path.relative(absoluteRoot, targetFile).split(path.sep).join("/")
        : undefined;
      const edge = { sourcePath, targetPath, ...reference };
      edges.push(edge);
      if (!targetPath) brokenImports.push(edge);
    }
  }

  if (cache && (rebuilt || next.length !== previous.size))
    await writeReferenceCache(absoluteRoot, next);
  budget.checkpoint();
  edges.sort(
    (left, right) =>
      compareText(left.sourcePath, right.sourcePath) ||
      left.start - right.start ||
      compareText(left.specifier, right.specifier),
  );
  brokenImports.sort(
    (left, right) =>
      compareText(left.sourcePath, right.sourcePath) ||
      left.start - right.start,
  );

  return {
    nodes,
    edges,
    brokenImports,
    cycles: findCycles(nodes, edges),
  };
}
