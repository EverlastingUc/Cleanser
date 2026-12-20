import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import { analyzeDataFlow } from "./data-flow.js";
import { collectProjectFiles, isSafeProjectFile } from "./cleaner.js";
import { inspectLanguage, grammars } from "./polyglot.js";

function scopeKind(node) {
  if (ts.isSourceFile(node)) return "file";
  if (ts.isFunctionLike(node)) return "function";
  if (ts.isClassLike(node)) return "class";
  if (ts.isCatchClause(node)) return "catch";
  if (
    ts.isBlock(node) ||
    ts.isCaseBlock(node) ||
    ts.isForStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isForInStatement(node)
  )
    return "block";
}
function binding(node) {
  return (
    ts.isVariableDeclaration(node) ||
    ts.isParameter(node) ||
    ts.isBindingElement(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isClassExpression(node)
  );
}
const defaults = {
  files: 10000,
  bytes: 64_000_000,
  symbols: 100000,
  calls: 100000,
  references: 500000,
  scopes: 200000,
};
export async function projectSymbols({
  root = process.cwd(),
  config,
  limits = {},
} = {}) {
  const bounds = { ...defaults, ...limits };
  for (const [name, value] of Object.entries(bounds)) {
    if (
      !Object.hasOwn(defaults, name) ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > defaults[name]
    )
      throw new Error("Invalid symbol limit: " + name);
  }
  function check(name, count) {
    if (count > bounds[name])
      throw new Error("Project symbol limit exceeded: " + name);
  }
  let bytes = 0,
    referenceCount = 0;

  root = path.resolve(root);
  const relative = (p) => path.relative(root, p).split(path.sep).join("/");
  const sources = new Map(),
    directories = new Set([root]),
    languages = [];
  for (const p of await collectProjectFiles(root, config)) {
    const ext = path.extname(p).toLowerCase();
    const script = /^\.(?:[mc]?[jt]s|[jt]sx)$/.test(ext);
    if ((!script && !grammars[ext]) || !(await isSafeProjectFile(root, p)))
      continue;
    check("files", sources.size + languages.length + 1);
    check("bytes", bytes + (await fs.stat(p)).size);
    const data = await fs.readFile(p);
    bytes += data.length;
    check("bytes", bytes);
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(data);
    if (!script) {
      languages.push(await inspectLanguage(text, relative(p)));
      continue;
    }
    sources.set(p, text);
    for (
      let d = path.dirname(p);
      d !== root && d !== path.dirname(d);
      d = path.dirname(d)
    )
      directories.add(d);
  }
  const options = {
    noEmit: true,
    noLib: true,
    types: [],
    allowJs: true,
    checkJs: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  // Restrict compiler reads to the exact files already approved by discovery.
  const host = {
    getSourceFile: (name, target) => {
      const key = path.resolve(name);
      return sources.has(key)
        ? ts.createSourceFile(key, sources.get(key), target, true)
        : undefined;
    },
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile() {},
    getCurrentDirectory: () => root,
    getDirectories: () => [],
    fileExists: (p) => sources.has(path.resolve(p)),
    directoryExists: (p) => directories.has(path.resolve(p)),
    readFile: (p) => sources.get(path.resolve(p)),
    getCanonicalFileName: (p) => p,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram([...sources.keys()], options, host);
  const checker = program.getTypeChecker();
  const scopes = [],
    symbols = [],
    calls = [],
    heritage = [],
    errors = [];
  const functions = new Map(),
    owners = new Map();
  const bySymbol = new Map(),
    scopeFor = new Map(),
    declarations = new Set();
  const trees = [...sources.keys()]
    .map((p) => program.getSourceFile(p))
    .filter(Boolean);
  function location(node) {
    const sf = node.getSourceFile(),
      start = node.getStart(sf),
      pos = sf.getLineAndCharacterOfPosition(start);
    return {
      filePath: relative(sf.fileName),
      start,
      end: node.end,
      line: pos.line + 1,
      column: pos.character + 1,
    };
  }
  function lookup(node) {
    let sym = checker.getSymbolAtLocation(node);
    if (sym?.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return bySymbol.get(sym);
  }
  function declare(node, parent) {
    const kind = scopeKind(node);
    let scope = parent;
    if (kind) {
      scope = {
        id: scopes.length,
        kind,
        parent: parent?.id ?? null,
        ...location(node),
      };
      check("scopes", scopes.length + 1);
      if (ts.isSourceFile(node))
        scope.environment = ts.isExternalModule(node) ? "module" : "global";
      if (
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node)
      )
        scope.loop = true;
      scope.functionScope =
        kind === "function" ? scope.id : (parent?.functionScope ?? null);
      scopes.push(scope);
      scopeFor.set(node, scope);
    }
    if (binding(node) && node.name && ts.isIdentifier(node.name)) {
      const sym = checker.getSymbolAtLocation(node.name);
      let owner =
        ts.isFunctionExpression(node) || ts.isClassExpression(node)
          ? scope
          : parent;
      let variable = ts.isVariableDeclaration(node) ? node : undefined;
      let declaration = node;
      if (ts.isBindingElement(node)) {
        let ancestor = node.parent;
        while (
          ancestor &&
          (ts.isBindingPattern(ancestor) || ts.isBindingElement(ancestor))
        ) {
          ancestor = ancestor.parent;
        }
        declaration = ancestor ?? node;
        if (ancestor && ts.isVariableDeclaration(ancestor)) variable = ancestor;
      }
      if (
        variable &&
        ts.isVariableDeclarationList(variable.parent) &&
        !(variable.parent.flags & ts.NodeFlags.BlockScoped)
      ) {
        while (owner && owner.kind !== "function" && owner.kind !== "file")
          owner = scopes[owner.parent];
      }
      if (sym && !bySymbol.has(sym)) {
        check("symbols", symbols.length + 1);
        const record = {
          id: symbols.length,
          scope: owner?.id,
          name: node.name.text,
          kind: ts.SyntaxKind[node.kind],
          ...location(node.name),
          references: [],
        };
        if (variable || ts.isParameter(declaration)) {
          record.hoisted = Boolean(
            variable &&
            ts.isVariableDeclarationList(variable.parent) &&
            !(variable.parent.flags & ts.NodeFlags.BlockScoped),
          );
          record.assignments = [];
          record.captured = false;
          record.possibleEscape = false;
          const implicit =
            ts.isParameter(declaration) ||
            ts.isCatchClause(declaration.parent) ||
            (ts.isVariableDeclarationList(declaration.parent) &&
              (ts.isForOfStatement(declaration.parent.parent) ||
                ts.isForInStatement(declaration.parent.parent)));
          const init =
            declaration.initializer ?? (implicit ? node.name : undefined);
          record.initialization = init ? location(init) : null;
        }
        owners.set(record, owner);
        symbols.push(record);
        bySymbol.set(sym, record);
      }
      declarations.add(node.name);
    }
    if (ts.isFunctionLike(node) && node.body) {
      const name =
        node.name ??
        (ts.isVariableDeclaration(node.parent) ||
        ts.isPropertyDeclaration(node.parent)
          ? node.parent.name
          : undefined);
      let record = name && lookup(name);
      if (!record || record.callable) {
        check("symbols", symbols.length + 1);
        record = {
          id: symbols.length,
          scope: parent?.id,
          name: ts.isConstructorDeclaration(node)
            ? "constructor"
            : (name?.getText().slice(0, 100) ?? "<anonymous>"),
          kind: ts.SyntaxKind[node.kind],
          ...location(node),
          references: [],
        };
        symbols.push(record);
      }
      record.callable = true;
      functions.set(node, record);
    }
    ts.forEachChild(node, (child) => declare(child, scope));
  }
  for (const tree of trees) {
    for (const diagnostic of program.getSyntacticDiagnostics(tree))
      errors.push({
        filePath: relative(tree.fileName),
        code: diagnostic.code,
        start: diagnostic.start,
      });
    declare(tree, undefined);
  }
  // Accept signatures tied to an included implementation. A callable type,
  // unresolved overload or union alone cannot identify a runtime destination.
  function target(call) {
    let expression = call.expression;
    while (ts.isParenthesizedExpression(expression))
      expression = expression.expression;
    if (
      ts.isElementAccessExpression(expression) &&
      !ts.isStringLiteralLike(expression.argumentExpression)
    )
      return;
    const type = checker.getTypeAtLocation(expression);
    if (
      type.isUnion() ||
      type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)
    )
      return;
    const signature = checker.getResolvedSignature(call);
    const decl = signature?.declaration;
    if (decl && functions.has(decl)) return functions.get(decl);
    const direct = lookup(expression);
    if (direct?.callable) return direct;
    if (ts.isNewExpression(call) && direct?.kind === "ClassDeclaration")
      return direct;
  }
  function visit(node, scope, caller) {
    scope = scopeFor.get(node) ?? scope;
    if (ts.isFunctionLike(node)) caller = functions.get(node)?.id;
    if (ts.isIdentifier(node) && !declarations.has(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? bySymbol.get(checker.getShorthandAssignmentValueSymbol(node.parent))
        : lookup(node);
      if (symbol) {
        check("references", ++referenceCount);
        const at = location(node);
        const assignment = ts.getAssignmentTargetKind(node);
        const access =
          assignment === ts.AssignmentKind.Compound
            ? "read-write"
            : assignment === ts.AssignmentKind.Definite
              ? "write"
              : "read";
        symbol.references.push({ ...at, scope: scope.id, access });
        if (symbol.assignments) {
          if (assignment !== ts.AssignmentKind.None)
            symbol.assignments.push(at);
          const owner = owners.get(symbol);
          if (
            (owner.functionScope !== null || owner.kind !== "file") &&
            owner.functionScope !== scope.functionScope &&
            at.filePath === symbol.filePath
          )
            symbol.captured = true;
          let value = node;
          while (
            ts.isParenthesizedExpression(value.parent) ||
            ts.isAsExpression(value.parent)
          )
            value = value.parent;
          const parent = value.parent;
          if (
            symbol.captured ||
            at.filePath !== symbol.filePath ||
            ts.isReturnStatement(parent) ||
            ts.isYieldExpression(parent) ||
            ts.isExportAssignment(parent) ||
            (ts.isArrowFunction(parent) && parent.body === value) ||
            ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
              parent.arguments?.includes(value)) ||
            (ts.isBinaryExpression(parent) &&
              parent.right === value &&
              ts.isAssignmentOperator(parent.operatorToken.kind))
          )
            symbol.possibleEscape = true;
        }
      }
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      check("calls", calls.length + 1);
      const callee = target(node);
      calls.push({
        from: caller ?? null,
        to: callee?.id ?? null,
        ...location(node),
      });
    }
    if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
      const from = node.name && lookup(node.name);
      if (from)
        for (const clause of node.heritageClauses ?? [])
          for (const type of clause.types) {
            const to = lookup(type.expression);
            heritage.push({
              from: from.id,
              to: to?.id ?? null,
              relation:
                clause.token === ts.SyntaxKind.ExtendsKeyword
                  ? "extends"
                  : "implements",
              ...location(type),
            });
          }
    }
    ts.forEachChild(node, (child) => visit(child, scope, caller));
  }
  for (const tree of trees) visit(tree);
  let ancestryCount = 0;
  const parents = new Map();
  for (const edge of heritage)
    if (edge.to !== null) {
      if (!parents.has(edge.from)) parents.set(edge.from, new Set());
      parents.get(edge.from).add(edge.to);
    }
  for (const symbol of symbols) {
    if (parents.has(symbol.id)) {
      const ancestors = new Set(parents.get(symbol.id));
      for (const id of ancestors) {
        check("references", referenceCount + ++ancestryCount);
        for (const next of parents.get(id) ?? []) ancestors.add(next);
      }
      ancestors.delete(symbol.id);
      symbol.ancestors = [...ancestors];
    }
    const local = symbol.references.filter(
      (r) => r.filePath === symbol.filePath,
    );
    symbol.lastReference = local.at(-1) ?? null;
    symbol.lastReferenceLine = local.reduce(
      (last, r) => Math.max(last, r.line),
      symbol.line,
    );
  }
  return {
    scopes,
    symbols,
    calls,
    heritage,
    errors,
    languages,
    dataFlow: analyzeDataFlow(program, { rootDir: root }),
  };
}

// Use numeric IDs for graph syntax. Source-controlled labels are plain text.
export function renderProjectCallGraph({ symbols, calls }) {
  const lines = ["flowchart TD"],
    edges = new Set(),
    files = new Map();
  const label = (text) => text.replace(/[^\p{L}\p{N} ._:/-]/gu, "_");
  const nodes = new Set(calls.flatMap((call) => [call.from, call.to]));
  for (const item of symbols) {
    if (item.callable || nodes.has(item.id)) {
      lines.push(
        `  function${item.id}["${label(item.filePath)}:${item.line} ${label(item.name)}"]`,
      );
    }
  }
  if (calls.some((c) => c.to === null))
    lines.push('  unknown["Unresolved target"]');
  for (const call of calls) {
    if (call.from === null && !files.has(call.filePath)) {
      const id = "file" + files.size;
      files.set(call.filePath, id);
      lines.push(`  ${id}["${label(call.filePath)} top level"]`);
    }
    const from =
      call.from === null ? files.get(call.filePath) : "function" + call.from;
    edges.add(
      call.to === null
        ? `  ${from} -.-> unknown`
        : `  ${from} --> function${call.to}`,
    );
  }
  return lines.length === 1
    ? "No function bodies found."
    : [...lines, ...edges].join("\n");
}
