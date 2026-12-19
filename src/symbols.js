import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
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
export async function projectSymbols({ root = process.cwd(), config } = {}) {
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
    const text = await fs.readFile(p, "utf8");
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
      if (ts.isBindingElement(node)) {
        let ancestor = node.parent;
        while (
          ancestor &&
          (ts.isBindingPattern(ancestor) || ts.isBindingElement(ancestor))
        ) {
          ancestor = ancestor.parent;
        }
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
        const record = {
          id: symbols.length,
          scope: owner?.id,
          name: node.name.text,
          kind: ts.SyntaxKind[node.kind],
          ...location(node.name),
          references: [],
        };
        symbols.push(record);
        bySymbol.set(sym, record);
      }
      declarations.add(node.name);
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
  function visit(node, scope, caller) {
    scope = scopeFor.get(node) ?? scope;
    if (ts.isFunctionLike(node)) {
      const name =
        node.name ??
        (ts.isVariableDeclaration(node.parent) ? node.parent.name : undefined);
      caller = name ? lookup(name)?.id : undefined;
    }
    if (ts.isIdentifier(node) && !declarations.has(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? bySymbol.get(checker.getShorthandAssignmentValueSymbol(node.parent))
        : lookup(node);
      if (symbol)
        symbol.references.push({ ...location(node), scope: scope.id });
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = lookup(node.expression);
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
  const parents = new Map();
  for (const edge of heritage)
    if (edge.to !== null) {
      if (!parents.has(edge.from)) parents.set(edge.from, new Set());
      parents.get(edge.from).add(edge.to);
    }
  for (const symbol of symbols) {
    if (parents.has(symbol.id)) {
      const ancestors = new Set(parents.get(symbol.id));
      for (const id of ancestors)
        for (const next of parents.get(id) ?? []) ancestors.add(next);
      ancestors.delete(symbol.id);
      symbol.ancestors = [...ancestors];
    }
    const local = symbol.references.filter(
      (r) => r.filePath === symbol.filePath,
    );
    symbol.lastReferenceLine = local.reduce(
      (last, r) => Math.max(last, r.line),
      symbol.line,
    );
  }
  return { scopes, symbols, calls, heritage, errors, languages };
}
