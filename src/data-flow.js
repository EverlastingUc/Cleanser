import path from "node:path";
import ts from "typescript";

// Data-flow foundation contributed by DeepSeek, adapted to Cleanser's ESM
// compiler host. Bounded may-reaching definitions and call summaries are
// approximations; they do not establish taint, purity or alias proofs.
export const LIMITS = Object.freeze({
  maxFunctions: 500,
  maxCfgNodesPerFunction: 4000,
  maxDefinitionsPerFunction: 5000,
  maxIterations: 64,
  maxTotalDefinitions: 50000,
  maxEdges: 100000,
  maxAliases: 1000,
  maxTotalReferences: 50000,
  maxTotalNodes: 50000,
  maxCalls: 10000,
  maxWork: 12000000,
  maxStateEntries: 250000,
  maxInterproceduralEdges: 100000,
  maxSummaryRounds: 64,
  maxHeapPathDepth: 8,
  maxHeapFacts: 50000,
});

export class LimitError extends Error {
  constructor(kind, detail) {
    super(`data-flow limit reached: ${kind}${detail ? ` (${detail})` : ""}`);
    this.code = "CLEANSER_DATAFLOW_LIMIT";
    this.kind = kind;
  }
}

function relPath(fileName, root) {
  const rel = path.relative(root, path.resolve(fileName));
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    return null;
  return rel.split(path.sep).join("/");
}

function locOf(node, sf, root) {
  const start = node.getStart(sf);
  const { line, character } = sf.getLineAndCharacterOfPosition(start);
  return {
    file: relPath(sf.fileName, root),
    line: line + 1,
    column: character + 1,
    offset: start,
  };
}

function isValueSymbol(sym) {
  if (!sym) return false;
  const flags = sym.getFlags?.() ?? 0;
  if (
    flags &
    (ts.SymbolFlags.Interface |
      ts.SymbolFlags.TypeAlias |
      ts.SymbolFlags.TypeParameter)
  )
    return false;
  return true;
}

function callId(node, root) {
  const sf = node.getSourceFile();
  return `call:${relPath(sf.fileName, root)}:${node.getStart(sf)}:${node.getEnd()}`;
}

function stableSymbolId(symbol, root) {
  if (!symbol) return null;
  const decls = symbol.getDeclarations?.() || [];
  if (decls.length === 0) return `external:${symbol.getName()}`;
  const d = decls[0];
  const sf = d.getSourceFile();
  const file = relPath(sf.fileName, root);
  return file === null
    ? `external:${symbol.getName()}`
    : `${file}:${d.getStart(sf)}:${symbol.getName()}`;
}

function unwrapExpression(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression?.(node)
  )
    node = node.expression;
  return node;
}

function accessPath(node, maxDepth) {
  const reversed = [];
  let cursor = unwrapExpression(node);
  while (
    ts.isPropertyAccessExpression(cursor) ||
    ts.isElementAccessExpression(cursor)
  ) {
    let key = null;
    if (
      ts.isPropertyAccessExpression(cursor) &&
      !ts.isPrivateIdentifier(cursor.name)
    )
      key = cursor.name.text;
    else if (ts.isElementAccessExpression(cursor)) {
      const arg = unwrapExpression(cursor.argumentExpression);
      if (ts.isStringLiteralLike(arg)) key = arg.text;
      else if (ts.isNumericLiteral(arg)) key = String(Number(arg.text));
    }
    reversed.push(key);
    cursor = unwrapExpression(cursor.expression);
  }
  if (!ts.isIdentifier(cursor)) return null;
  const segments = reversed.reverse();
  const wildcard = segments.indexOf(null);
  const path = wildcard < 0 ? segments : segments.slice(0, wildcard + 1);
  return {
    root: cursor,
    path:
      path.length > maxDepth ? [...path.slice(0, maxDepth - 1), null] : path,
  };
}

function displayPath(parts) {
  return parts
    .map((part, i) =>
      part === null
        ? i
          ? ".*"
          : "*"
        : /^[\p{ID_Start}$_][\p{ID_Continue}$]*$|^\d+$/u.test(part)
          ? (i ? "." : "") + part
          : `[${JSON.stringify(part)}]`,
    )
    .join("");
}

function pathOverlaps(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === null || b[i] === null) return true;
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pathContains(parent, child) {
  return (
    parent.length <= child.length &&
    parent.every((part, i) => part !== null && part === child[i])
  );
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* CFG construction per function                                       */
/* ------------------------------------------------------------------ */

function buildFunctionCfg(
  fnNode,
  bodyNode,
  checker,
  root,
  fnId,
  limits,
  spend,
) {
  const loopTargets = [];
  const finallyStack = [];
  let pendingLabels = [];
  let condDepth = 0;
  const argStack = [];
  const calls = [];
  const returns = [];
  const limitations = new Set();
  const paramDefs = [];
  const conditionally = (fn) => {
    condDepth++;
    try {
      return fn();
    } finally {
      condDepth--;
    }
  };
  const unsupported = (kind) => {
    throw new LimitError("unsupported-" + kind, fnId);
  };
  const nodes = [];
  const defs = [];
  const uses = [];
  const aliases = [];
  let nodeSeq = 0;
  let defSeq = 0;
  let useSeq = 0;
  let aliasSeq = 0;

  function mkNode(kind, location) {
    spend();
    if (nodes.length >= limits.maxCfgNodesPerFunction) {
      throw new LimitError("cfg-nodes", fnId);
    }
    const id = `${fnId}:n${nodeSeq++}`;
    const n = {
      id,
      kind,
      location,
      successors: [],
      predecessors: [],
      defs: [],
      uses: [],
      events: [],
      in: new Set(),
      out: new Set(),
      terminator: false,
    };
    nodes.push(n);
    return n;
  }

  function edge(a, b) {
    if (!a || !b) return;
    if (!a.successors.includes(b.id)) a.successors.push(b.id);
    if (!b.predecessors.includes(a.id)) b.predecessors.push(a.id);
  }

  const NO_SRC = Object.freeze({ sources: [], calls: [] });
  const mark = (cfgNode) => ({
    ev: cfgNode.events.length,
    calls: calls.length,
    depth: argStack.length,
  });
  const usesById = new Map();
  const collect = (cfgNode, m) => ({
    sources: cfgNode.events
      .slice(m.ev)
      .filter((e) => e.use)
      .map((e) => ({
        use: e.use,
        chain: usesById.get(e.use).argChain.slice(m.depth),
      })),
    calls: calls
      .slice(m.calls)
      .map((c) => ({ call: c.key, chain: c.chain.slice(m.depth) })),
  });
  const mergeSrc = (a, b) => ({
    sources: [...a.sources, ...b.sources],
    calls: [...a.calls, ...b.calls],
  });

  function addPathUse(cfgNode, rootSym, propertyPath, ident) {
    const propertyName = displayPath(propertyPath);
    spend();
    if (uses.length >= limits.maxDefinitionsPerFunction)
      throw new LimitError("definitions", fnId);
    let importedFrom;
    if (rootSym.flags & ts.SymbolFlags.Alias) {
      const target = checker.getAliasedSymbol(rootSym);
      if (target?.declarations?.length) {
        importedFrom = stableSymbolId(rootSym, root);
        rootSym = target;
      }
    }
    const sid = stableSymbolId(rootSym, root);
    if (!sid) return;
    let owner = rootSym.valueDeclaration ?? rootSym.declarations?.[0];
    while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
      owner = owner.parent;
    const u = {
      id: `${fnId}:u${useSeq++}`,
      symbolId: `${sid}.${propertyName}`,
      kind: "property-read",
      baseSymbolId: sid,
      propertyName,
      propertyPath,
      external: owner !== fnNode,
      ...(importedFrom ? { importedFrom } : {}),
      argChain: argStack.map((x) => `${x.key}#${x.index}`),
      location: locOf(ident, ident.getSourceFile(), root),
      nodeId: cfgNode.id,
    };
    uses.push(u);
    usesById.set(u.id, u);
    cfgNode.uses.push(u.id);
    cfgNode.events.push({ use: u.id });
  }

  function rootIdentifier(expr) {
    let e = expr;
    for (;;) {
      if (
        ts.isParenthesizedExpression(e) ||
        ts.isAsExpression(e) ||
        ts.isNonNullExpression(e) ||
        ts.isTypeAssertionExpression(e) ||
        ts.isSatisfiesExpression?.(e)
      )
        e = e.expression;
      else if (
        ts.isPropertyAccessExpression(e) ||
        ts.isElementAccessExpression(e)
      )
        e = e.expression;
      else break;
    }
    return ts.isIdentifier(e) ? e : null;
  }

  function isObjectLike(node) {
    const t = checker.getTypeAtLocation(node);
    return !(
      t.flags &
      (ts.TypeFlags.NumberLike |
        ts.TypeFlags.StringLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.BigIntLike |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Null |
        ts.TypeFlags.Void |
        ts.TypeFlags.Never |
        ts.TypeFlags.EnumLike)
    );
  }

  function addUse(ident, cfgNode, kind, explicitSymbol, opts = {}) {
    spend();
    if (uses.length >= limits.maxDefinitionsPerFunction) {
      throw new LimitError("definitions", fnId);
    }
    let sym = explicitSymbol ?? checker.getSymbolAtLocation(ident);
    let importedFrom;
    if (sym && sym.flags & ts.SymbolFlags.Alias) {
      try {
        const target = checker.getAliasedSymbol(sym);
        if (target && target.declarations?.length) {
          importedFrom = stableSymbolId(sym, root);
          sym = target;
        }
      } catch {
        /* keep the alias symbol */
      }
    }
    if (!sym || !isValueSymbol(sym)) return;
    const sid = stableSymbolId(sym, root);
    if (!sid) return;
    const declaration = sym.valueDeclaration ?? sym.declarations?.[0];
    let owner = declaration;
    while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
      owner = owner.parent;
    const u = {
      id: `${fnId}:u${useSeq++}`,
      symbolId: sid,
      kind: kind || "read",
      external: owner !== fnNode,
      argChain: argStack.map((x) => `${x.key}#${x.index}`),
      location: locOf(ident, ident.getSourceFile(), root),
      nodeId: cfgNode.id,
    };
    if (opts.baseOfAccess) u.baseOfAccess = true;
    if (importedFrom) u.importedFrom = importedFrom;
    usesById.set(u.id, u);
    uses.push(u);
    cfgNode.uses.push(u.id);
    cfgNode.events.push({ use: u.id });
  }

  function addDef(target, cfgNode, kind, src = NO_SRC) {
    spend();
    if (defs.length >= limits.maxDefinitionsPerFunction) {
      throw new LimitError("definitions", fnId);
    }
    if (ts.isIdentifier(target)) {
      const sym = checker.getSymbolAtLocation(target);
      if (!sym || !isValueSymbol(sym)) return;
      const sid = stableSymbolId(sym, root);
      if (!sid) return;
      let owner = sym.valueDeclaration ?? sym.declarations?.[0];
      while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
        owner = owner.parent;
      const d = {
        id: `${fnId}:d${defSeq++}`,
        symbolId: sid,
        ...(owner !== fnNode ? { external: true } : {}),
        kind,
        conditional: condDepth > 0,
        sources: src.sources,
        calls: src.calls,
        location: locOf(target, target.getSourceFile(), root),
        nodeId: cfgNode.id,
      };
      defs.push(d);
      cfgNode.defs.push(d.id);
      cfgNode.events.push({ def: d.id });
    } else if (
      ts.isObjectBindingPattern(target) ||
      ts.isArrayBindingPattern(target)
    ) {
      for (const el of target.elements) {
        if (!ts.isBindingElement(el)) continue;
        if (el.propertyName && ts.isComputedPropertyName(el.propertyName))
          walkExpr(el.propertyName.expression, cfgNode);
        let elSrc = src;
        if (el.initializer) {
          const m = mark(cfgNode);
          conditionally(() => walkExpr(el.initializer, cfgNode));
          elSrc = mergeSrc(src, collect(cfgNode, m));
        }
        addDef(
          el.name,
          cfgNode,
          kind === "parameter" ? kind : "destructure",
          elSrc,
        );
      }
    } else if (
      ts.isPropertyAccessExpression(target) ||
      ts.isElementAccessExpression(target)
    ) {
      const rootId = rootIdentifier(target.expression);
      let objSym = rootId && checker.getSymbolAtLocation(rootId);
      if (objSym && objSym.flags & ts.SymbolFlags.Alias)
        objSym = checker.getAliasedSymbol(objSym);
      const sid =
        objSym && isValueSymbol(objSym) && stableSymbolId(objSym, root);
      if (sid) {
        const propertyPath = accessPath(target, limits.maxHeapPathDepth)
          ?.path ?? [null];
        const propName = displayPath(propertyPath);
        let owner = objSym.valueDeclaration ?? objSym.declarations?.[0];
        while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
          owner = owner.parent;
        const d = {
          id: `${fnId}:d${defSeq++}`,
          symbolId: `${sid}.${propName}`,
          kind: "property-write",
          // wildcard/deep writes cannot kill a specific path
          conditional: condDepth > 0 || propertyPath.includes(null),
          baseSymbolId: sid,
          external: owner !== fnNode,
          propertyName: propName,
          propertyPath,
          sources: src.sources,
          calls: src.calls,
          location: locOf(target.name || target, target.getSourceFile(), root),
          nodeId: cfgNode.id,
        };
        if (defs.length >= limits.maxDefinitionsPerFunction)
          throw new LimitError("definitions", fnId);
        defs.push(d);
        cfgNode.defs.push(d.id);
        cfgNode.events.push({ def: d.id });
      }
    }
  }

  function addAlias(target, rhs, cfgNode) {
    if (!isObjectLike(target)) return;
    const last = defs.at(-1);
    if (
      !last ||
      last.nodeId !== cfgNode.id ||
      last.location.offset !==
        (ts.isPropertyAccessExpression(target) ? target.name : target).getStart(
          target.getSourceFile(),
        )
    )
      return;
    const sources = [];
    let fresh = false;
    const collectSource = (expr, depth = 0) => {
      spend();
      if (depth > limits.maxHeapPathDepth) {
        fresh = true;
        return;
      }
      expr = unwrapExpression(expr);
      if (ts.isConditionalExpression(expr)) {
        collectSource(expr.whenTrue, depth + 1);
        collectSource(expr.whenFalse, depth + 1);
        return;
      }
      if (
        ts.isBinaryExpression(expr) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(expr.operatorToken.kind)
      ) {
        collectSource(expr.left, depth + 1);
        collectSource(expr.right, depth + 1);
        return;
      }
      const source = accessPath(expr, limits.maxHeapPathDepth);
      if (!source || !isObjectLike(expr)) {
        fresh = true;
        return;
      }
      let sym = checker.getSymbolAtLocation(source.root);
      if (sym?.flags & ts.SymbolFlags.Alias)
        sym = checker.getAliasedSymbol(sym);
      const symbol = stableSymbolId(sym, root);
      if (!symbol) {
        fresh = true;
        return;
      }
      sources.push({ symbol, path: source.path });
    };
    collectSource(rhs);
    if (!sources.length) return;
    const unique = [
      ...new Map(sources.map((src) => [JSON.stringify(src), src])).values(),
    ];
    if (unique.length === 1 && !fresh) last.aliasSource = unique[0];
    else {
      last.aliasSources = unique;
      last.aliasMayAllocate = fresh;
    }
    if (!ts.isIdentifier(target)) return;
    for (const src of unique) {
      if (aliases.length >= limits.maxAliases)
        throw new LimitError("aliases", fnId);
      aliases.push({
        id: fnId + ":a" + aliasSeq++,
        kind: src.path.length ? "field" : "identifier",
        target: last.symbolId,
        source: src.symbol,
        sourcePath: src.path,
        location: last.location,
        nodeId: cfgNode.id,
      });
    }
  }

  function targetReads(node, cfgNode) {
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const member = ts.isPropertyAccessExpression(node)
        ? checker.getSymbolAtLocation(node.name)
        : checker.getSymbolAtLocation(node.argumentExpression);
      const accessor = member?.declarations?.some(
        (d) => ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d),
      );
      if (accessor) limitations.add("accessor-effects-not-modeled");
      if (ts.isIdentifier(node.expression))
        addUse(node.expression, cfgNode, "read", undefined, {
          baseOfAccess: true,
        });
      else walkExpr(node.expression, cfgNode);
      if (ts.isElementAccessExpression(node))
        walkExpr(node.argumentExpression, cfgNode);
      // Receiver can be changed by arbitrary getter/setter implementations.
      // The hidden call and its external effects remain explicitly incomplete.
      if (accessor) {
        const pathInfo = accessPath(node.expression, limits.maxHeapPathDepth);
        let symbol = pathInfo && checker.getSymbolAtLocation(pathInfo.root);
        if (symbol?.flags & ts.SymbolFlags.Alias)
          symbol = checker.getAliasedSymbol(symbol);
        const sid = stableSymbolId(symbol, root);
        if (sid) {
          if (defs.length >= limits.maxDefinitionsPerFunction)
            throw new LimitError("definitions", fnId);
          const propertyPath = [...pathInfo.path, null];
          let owner = symbol.valueDeclaration ?? symbol.declarations?.[0];
          while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
            owner = owner.parent;
          const d = {
            external: owner !== fnNode,
            id: fnId + ":d" + defSeq++,
            symbolId: sid + "." + displayPath(propertyPath),
            kind: "accessor-effect",
            baseSymbolId: sid,
            propertyName: displayPath(propertyPath),
            propertyPath,
            conditional: true,
            sources: [],
            calls: [],
            location: locOf(node, node.getSourceFile(), root),
            nodeId: cfgNode.id,
          };
          defs.push(d);
          cfgNode.defs.push(d.id);
          cfgNode.events.push({ def: d.id });
        }
      }
    } else if (!ts.isIdentifier(node)) unsupported("assignment-target");
  }

  function hasWrite(node) {
    spend();
    if (ts.isFunctionLike(node)) return false;
    if (
      ts.isBinaryExpression(node) &&
      ts.isAssignmentOperator(node.operatorToken.kind)
    )
      return true;
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
        node.operator,
      )
    )
      return true;
    return Boolean(
      ts.forEachChild(node, (child) => hasWrite(child) || undefined),
    );
  }

  function walkExpr(node, cfgNode) {
    if (!node || ts.isTypeNode(node) || ts.isFunctionLike(node)) return;
    spend();
    if (ts.isIdentifier(node)) {
      addUse(node, cfgNode, "read");
      return;
    }
    if (ts.isClassExpression(node)) unsupported("class-expression");
    if (ts.isDeleteExpression(node)) {
      targetReads(node.expression, cfgNode);
      if (node.expression.flags & ts.NodeFlags.OptionalChain)
        conditionally(() => addDef(node.expression, cfgNode, "assignment"));
      else addDef(node.expression, cfgNode, "assignment");
      return;
    }
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      if (node.flags & ts.NodeFlags.OptionalChain)
        conditionally(() => targetReads(node, cfgNode));
      else targetReads(node, cfgNode);
      const rootId = rootIdentifier(node.expression);
      const rootSym = rootId && checker.getSymbolAtLocation(rootId);
      if (rootSym && isValueSymbol(rootSym)) {
        const access = accessPath(node, limits.maxHeapPathDepth);
        if (access)
          addPathUse(cfgNode, rootSym, access.path, node.name ?? node);
        if (
          access?.path.length === 1 &&
          access.path[0] !== null &&
          rootSym.declarations?.some(ts.isNamespaceImport)
        ) {
          const exported = checker
            .getTypeAtLocation(rootId)
            .getProperty(access.path[0]);
          if (exported) addUse(node.name ?? node, cfgNode, "read", exported);
        }
      }
      return;
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      addUse(
        node.name,
        cfgNode,
        "read",
        checker.getShorthandAssignmentValueSymbol(node),
      );
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      if (ts.isComputedPropertyName(node.name))
        walkExpr(node.name.expression, cfgNode);
      walkExpr(node.initializer, cfgNode);
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (ts.isAssignmentOperator(op)) {
        const logical = [
          ts.SyntaxKind.AmpersandAmpersandEqualsToken,
          ts.SyntaxKind.BarBarEqualsToken,
          ts.SyntaxKind.QuestionQuestionEqualsToken,
        ].includes(op);
        const m = mark(cfgNode);
        if (op === ts.SyntaxKind.EqualsToken) targetReads(node.left, cfgNode);
        else walkExpr(node.left, cfgNode);
        const mRhs = op === ts.SyntaxKind.EqualsToken ? m : m;
        if (op === ts.SyntaxKind.EqualsToken) {
          // sources are only the right-hand side (plus target base reads
          // are not value sources)
          const mr = mark(cfgNode);
          walkExpr(node.right, cfgNode);
          addDef(node.left, cfgNode, "assignment", collect(cfgNode, mr));
        } else if (logical) {
          conditionally(() => {
            walkExpr(node.right, cfgNode);
            addDef(node.left, cfgNode, "assignment", collect(cfgNode, mRhs));
          });
          return;
        } else {
          walkExpr(node.right, cfgNode);
          addDef(node.left, cfgNode, "assignment", collect(cfgNode, mRhs));
        }
        if (op === ts.SyntaxKind.EqualsToken)
          addAlias(node.left, node.right, cfgNode);
        return;
      }
      if (
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(op)
      ) {
        walkExpr(node.left, cfgNode);
        conditionally(() => walkExpr(node.right, cfgNode));
        return;
      }
      walkExpr(node.left, cfgNode);
      walkExpr(node.right, cfgNode);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      walkExpr(node.condition, cfgNode);
      conditionally(() => {
        walkExpr(node.whenTrue, cfgNode);
        walkExpr(node.whenFalse, cfgNode);
      });
      return;
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      const m = mark(cfgNode);
      walkExpr(node.operand, cfgNode);
      if (
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
          node.operator,
        )
      ) {
        addDef(node.operand, cfgNode, "assignment", collect(cfgNode, m));
      }
      return;
    }
    if (
      ts.isCallExpression(node) &&
      node.flags & ts.NodeFlags.OptionalChain &&
      hasWrite(node)
    ) {
      conditionally(() => walkCall(node, cfgNode));
      return;
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      walkCall(node, cfgNode);
      return;
    }
    ts.forEachChild(node, (c) => walkExpr(c, cfgNode));
  }

  function walkCall(node, cfgNode) {
    const key = callId(node, root);
    if (calls.length >= limits.maxCalls) throw new LimitError("calls", fnId);
    const rec = {
      key,
      node,
      nodeId: cfgNode.id,
      chain: argStack.map((x) => `${x.key}#${x.index}`),
      argUses: [],
      args: [],
      spread: false,
    };
    calls.push(rec);
    walkExpr(node.expression, cfgNode);
    const effectDefs = [];
    if (
      ts.isPropertyAccessExpression(node.expression) ||
      ts.isElementAccessExpression(node.expression)
    ) {
      const receiver = node.expression.expression;
      const ident = rootIdentifier(receiver);
      let symbol = ident && checker.getSymbolAtLocation(ident);
      // Namespace-object dispatch is checked on the original expression;
      // the heap base uses the same imported symbol identity as property reads.
      if (symbol?.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      if (symbol && isObjectLike(receiver)) {
        rec.receiver = stableSymbolId(symbol, root);
        effectDefs.push({ i: -1, sid: rec.receiver, arg: receiver });
      }
    }
    for (const [i, raw] of (node.arguments ?? []).entries()) {
      const spread = ts.isSpreadElement(raw);
      if (spread) rec.spread = true;
      const arg = spread ? raw.expression : raw;
      const m = mark(cfgNode);
      argStack.push({ key, index: i });
      walkExpr(arg, cfgNode);
      argStack.pop();
      for (const e of cfgNode.events.slice(m.ev))
        if (e.use) rec.argUses.push(e.use);
      const rootId = rootIdentifier(arg);
      let sym = rootId && checker.getSymbolAtLocation(rootId);
      if (sym && sym.flags & ts.SymbolFlags.Alias)
        sym = checker.getAliasedSymbol(sym);
      const sid = sym && isValueSymbol(sym) ? stableSymbolId(sym, root) : null;
      const objectLike = Boolean(sid && isObjectLike(arg));
      rec.args.push({
        index: i,
        spread,
        rootSymbol: sid,
        objectLike,
        location: locOf(arg, arg.getSourceFile(), root),
      });
      if (objectLike) effectDefs.push({ i, sid, arg });
    }
    cfgNode.events.push({ call: key });
    // Possible callee mutation of object-like arguments (activated by the
    // solver loop: always for unknown calls, by summary for resolved ones).
    for (const { i, sid, arg } of effectDefs) {
      if (defs.length >= limits.maxDefinitionsPerFunction)
        throw new LimitError("definitions", fnId);
      const ident = rootIdentifier(arg);
      let sym = ident && checker.getSymbolAtLocation(ident);
      if (sym?.flags & ts.SymbolFlags.Alias)
        sym = checker.getAliasedSymbol(sym);
      let owner = sym?.valueDeclaration ?? sym?.declarations?.[0];
      while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
        owner = owner.parent;
      const d = {
        id: `${fnId}:d${defSeq++}`,
        symbolId: `${sid}.${displayPath([...(accessPath(arg, limits.maxHeapPathDepth)?.path ?? []), null])}`,
        kind: "call-effect",
        external: owner !== fnNode,
        conditional: true,
        baseSymbolId: sid,
        propertyName: displayPath([
          ...(accessPath(arg, limits.maxHeapPathDepth)?.path ?? []),
          null,
        ]),
        propertyPath: [
          ...(accessPath(arg, limits.maxHeapPathDepth)?.path ?? []),
          null,
        ],
        effect: { call: key, index: i },
        active: false,
        sources: [],
        calls: [],
        location: locOf(arg, arg.getSourceFile(), root),
        nodeId: cfgNode.id,
      };
      defs.push(d);
      cfgNode.defs.push(d.id);
      cfgNode.events.push({ def: d.id });
    }
    rec.effectDefIds = effectDefs.map(
      (_, k) => defs[defs.length - effectDefs.length + k].id,
    );
  }

  // A transfer (break/continue/return/throw) leaving `depth` finally levels
  // must run each enclosing finally block first. We route through the finally
  // entry node and record the pending continuation so the finally exit gets an
  // edge to the real destination (sound over-approximation: finally exit also
  // flows to every recorded continuation).
  function routeTransfer(from, dest, depth) {
    let cur = from;
    for (let i = finallyStack.length - 1; i >= depth; i--) {
      const f = finallyStack[i];
      edge(cur, f.entry);
      cur = f.exit;
      f.exitNodes.push(f.exit);
    }
    edge(cur, dest);
  }

  function takeLabels() {
    const l = pendingLabels;
    pendingLabels = [];
    return l;
  }

  function buildStmtList(stmts, incoming, exitNode) {
    let cur = incoming;
    let terminated = false;
    for (const stmt of stmts) {
      const r = buildStmt(stmt, cur, exitNode);
      cur = r.next;
      if (r.terminated) {
        terminated = true;
        if (!cur) break;
      }
      if (!cur) break;
    }
    return { next: cur, terminated };
  }

  function buildStmt(stmt, incoming, exitNode) {
    spend();
    if (
      ts.isFunctionDeclaration(stmt) ||
      ts.isImportDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt)
    )
      return { next: incoming, terminated: false };
    if (ts.isClassDeclaration(stmt) || ts.isWithStatement(stmt))
      unsupported(ts.SyntaxKind[stmt.kind]);
    if (ts.isLabeledStatement(stmt)) {
      pendingLabels.push(stmt.label.text);
      const inner = stmt.statement;
      if (
        ts.isForStatement(inner) ||
        ts.isWhileStatement(inner) ||
        ts.isDoStatement(inner) ||
        ts.isForInStatement(inner) ||
        ts.isForOfStatement(inner) ||
        ts.isSwitchStatement(inner) ||
        ts.isLabeledStatement(inner)
      )
        return buildStmt(inner, incoming, exitNode);
      // labeled plain statement/block: only `break label` can target it
      const after = mkNode("merge", locOf(stmt, stmt.getSourceFile(), root));
      const labels = pendingLabels;
      pendingLabels = [];
      loopTargets.push({
        break: after,
        continue: null,
        labelOnly: true,
        labels,
        depth: finallyStack.length,
      });
      const r = buildStmt(inner, incoming, exitNode);
      loopTargets.pop();
      if (r.next) edge(r.next, after);
      return {
        next: after.predecessors.length ? after : null,
        terminated: !after.predecessors.length,
      };
    }
    if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
      const isBreak = ts.isBreakStatement(stmt);
      let target;
      for (let i = loopTargets.length - 1; i >= 0; i--) {
        const t = loopTargets[i];
        if (stmt.label) {
          if (t.labels.includes(stmt.label.text) && (isBreak || t.continue)) {
            target = t;
            break;
          }
        } else if (isBreak ? !t.labelOnly : t.continue) {
          if (isBreak || !t.switchOnly) {
            target = t;
            break;
          }
        }
      }
      if (!target) unsupported("labeled-transfer");
      routeTransfer(
        incoming,
        isBreak ? target.break : target.continue,
        target.depth,
      );
      return { next: null, terminated: true };
    }
    if (stmt.kind === ts.SyntaxKind.EmptyStatement) {
      return { next: incoming, terminated: false };
    }

    if (ts.isBlock(stmt)) {
      return buildStmtList(stmt.statements, incoming, exitNode);
    }

    if (ts.isVariableStatement(stmt)) {
      if (stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword))
        return { next: incoming, terminated: false };
      const n = mkNode("decl", locOf(stmt, stmt.getSourceFile(), root));
      edge(incoming, n);
      for (const decl of stmt.declarationList.declarations) {
        if (
          !decl.initializer &&
          !(stmt.declarationList.flags & ts.NodeFlags.BlockScoped)
        )
          continue;
        const m = mark(n);
        if (decl.initializer) walkExpr(decl.initializer, n);
        addDef(decl.name, n, "declaration", collect(n, m));
        if (decl.initializer) addAlias(decl.name, decl.initializer, n);
      }
      return { next: n, terminated: false };
    }

    if (ts.isExpressionStatement(stmt)) {
      const n = mkNode("expr", locOf(stmt, stmt.getSourceFile(), root));
      edge(incoming, n);
      walkExpr(stmt.expression, n);
      return { next: n, terminated: false };
    }

    if (ts.isIfStatement(stmt)) {
      const cond = mkNode(
        "branch",
        locOf(stmt.expression, stmt.expression.getSourceFile(), root),
      );
      edge(incoming, cond);
      walkExpr(stmt.expression, cond);

      const thenNode = mkNode(
        "block",
        locOf(stmt.thenStatement, stmt.thenStatement.getSourceFile(), root),
      );
      edge(cond, thenNode);
      const thenRes = buildStmt(stmt.thenStatement, thenNode, exitNode);

      const merge = mkNode("merge", locOf(stmt, stmt.getSourceFile(), root));
      if (thenRes.next) edge(thenRes.next, merge);

      if (stmt.elseStatement) {
        const elseNode = mkNode(
          "block",
          locOf(stmt.elseStatement, stmt.elseStatement.getSourceFile(), root),
        );
        edge(cond, elseNode);
        const elseRes = buildStmt(stmt.elseStatement, elseNode, exitNode);
        if (elseRes.next) edge(elseRes.next, merge);
      } else {
        edge(cond, merge);
      }
      return {
        next: merge.predecessors.length ? merge : null,
        terminated: !merge.predecessors.length,
      };
    }

    if (ts.isWhileStatement(stmt) || ts.isDoStatement(stmt)) {
      const header = mkNode(
        "loop-header",
        locOf(stmt.expression, stmt.getSourceFile(), root),
      );
      const body = mkNode(
        "block",
        locOf(stmt.statement, stmt.getSourceFile(), root),
      );
      const after = mkNode("merge", locOf(stmt, stmt.getSourceFile(), root));
      edge(incoming, ts.isDoStatement(stmt) ? body : header);
      walkExpr(stmt.expression, header);
      edge(header, body);
      edge(header, after);
      loopTargets.push({
        break: after,
        continue: header,
        labels: takeLabels(),
        depth: finallyStack.length,
      });
      const bodyRes = buildStmt(stmt.statement, body, exitNode);
      loopTargets.pop();
      if (bodyRes.next) edge(bodyRes.next, header);
      return { next: after, terminated: false };
    }

    if (ts.isForStatement(stmt)) {
      const here = locOf(stmt, stmt.getSourceFile(), root);
      const init = mkNode("decl", here);
      edge(incoming, init);
      if (stmt.initializer) {
        if (ts.isVariableDeclarationList(stmt.initializer)) {
          for (const decl of stmt.initializer.declarations) {
            if (
              !decl.initializer &&
              !(stmt.initializer.flags & ts.NodeFlags.BlockScoped)
            )
              continue;
            const m = mark(init);
            if (decl.initializer) walkExpr(decl.initializer, init);
            addDef(decl.name, init, "declaration", collect(init, m));
            if (decl.initializer) addAlias(decl.name, decl.initializer, init);
          }
        } else walkExpr(stmt.initializer, init);
      }
      const header = mkNode("loop-header", here);
      edge(init, header);
      if (stmt.condition) walkExpr(stmt.condition, header);
      const body = mkNode("block", here);
      const increment = mkNode("expr", here);
      const after = mkNode("merge", here);
      edge(header, body);
      if (stmt.condition) edge(header, after);
      loopTargets.push({
        break: after,
        continue: increment,
        labels: takeLabels(),
        depth: finallyStack.length,
      });
      const bodyRes = buildStmt(stmt.statement, body, exitNode);
      loopTargets.pop();
      if (bodyRes.next) edge(bodyRes.next, increment);
      if (stmt.incrementor) walkExpr(stmt.incrementor, increment);
      edge(increment, header);
      return {
        next: after.predecessors.length ? after : null,
        terminated: !after.predecessors.length,
      };
    }

    if (ts.isForOfStatement(stmt) || ts.isForInStatement(stmt)) {
      const here = locOf(stmt, stmt.getSourceFile(), root);
      const iterable = mkNode("expr", here);
      edge(incoming, iterable);
      const mIter = mark(iterable);
      walkExpr(stmt.expression, iterable);
      const iterSrc = collect(iterable, mIter);
      const header = mkNode("loop-header", here);
      edge(iterable, header);
      const body = mkNode("block", here);
      const after = mkNode("merge", here);
      edge(header, body);
      edge(header, after);
      if (ts.isVariableDeclarationList(stmt.initializer)) {
        for (const decl of stmt.initializer.declarations)
          addDef(decl.name, body, "loop-binding", iterSrc);
      } else {
        targetReads(stmt.initializer, body);
        addDef(stmt.initializer, body, "loop-binding", iterSrc);
      }
      loopTargets.push({
        break: after,
        continue: header,
        labels: takeLabels(),
        depth: finallyStack.length,
      });
      const bodyRes = buildStmt(stmt.statement, body, exitNode);
      loopTargets.pop();
      if (bodyRes.next) edge(bodyRes.next, header);
      return { next: after, terminated: false };
    }

    if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) {
      const n = mkNode(
        ts.isReturnStatement(stmt) ? "return" : "throw",
        locOf(stmt, stmt.getSourceFile(), root),
      );
      edge(incoming, n);
      const mRet = mark(n);
      if (stmt.expression) walkExpr(stmt.expression, n);
      if (ts.isReturnStatement(stmt))
        returns.push({
          node: n.id,
          mayCarryClosure: Boolean(
            stmt.expression && isObjectLike(stmt.expression),
          ),
          ...collect(n, mRet),
        });
      n.terminator = true;
      routeTransfer(n, exitNode, 0);
      return { next: null, terminated: true };
    }

    if (ts.isSwitchStatement(stmt)) {
      const here = locOf(stmt, stmt.getSourceFile(), root);
      const disc = mkNode("expr", here);
      edge(incoming, disc);
      walkExpr(stmt.expression, disc);
      for (const clause of stmt.caseBlock.clauses)
        if (ts.isCaseClause(clause))
          conditionally(() => walkExpr(clause.expression, disc));
      const after = mkNode("merge", here);
      loopTargets.push({
        break: after,
        continue: null,
        switchOnly: true,
        labels: takeLabels(),
        depth: finallyStack.length,
      });
      let previous = null; // fallthrough from the preceding clause
      let hasDefault = false;
      for (const clause of stmt.caseBlock.clauses) {
        if (ts.isDefaultClause(clause)) hasDefault = true;
        const entryNode = mkNode(
          "block",
          locOf(clause, clause.getSourceFile(), root),
        );
        edge(disc, entryNode);
        if (previous) edge(previous, entryNode);
        const r = buildStmtList(clause.statements, entryNode, exitNode);
        previous = r.next;
      }
      loopTargets.pop();
      if (previous) edge(previous, after);
      if (!hasDefault) edge(disc, after);
      return {
        next: after.predecessors.length ? after : null,
        terminated: !after.predecessors.length,
      };
    }

    if (ts.isTryStatement(stmt)) {
      const here = locOf(stmt, stmt.getSourceFile(), root);
      const tryEntry = mkNode("block", here);
      edge(incoming, tryEntry);
      const after = mkNode("merge", here);
      let fin = null;
      if (stmt.finallyBlock) {
        fin = {
          entry: mkNode(
            "block",
            locOf(stmt.finallyBlock, stmt.getSourceFile(), root),
          ),
          exit: mkNode(
            "merge",
            locOf(stmt.finallyBlock, stmt.getSourceFile(), root),
          ),
          exitNodes: [],
        };
        finallyStack.push(fin);
      }
      // Any node created while building the try block may throw: the catch
      // (or finally) entry is reachable from the state before and after each.
      const tryStart = nodes.length;
      const tryRes = buildStmt(stmt.tryBlock, tryEntry, exitNode);
      const tryNodes = [tryEntry, ...nodes.slice(tryStart)];
      let catchRes = null;
      let handler = null;
      if (stmt.catchClause) {
        handler = mkNode(
          "block",
          locOf(stmt.catchClause, stmt.getSourceFile(), root),
        );
        for (const n of tryNodes) edge(n, handler);
        const vd = stmt.catchClause.variableDeclaration;
        if (vd) addDef(vd.name, handler, "catch-binding");
        const catchStart = nodes.length;
        catchRes = buildStmt(stmt.catchClause.block, handler, exitNode);
        if (fin) {
          // exceptions inside catch flow to finally
          for (const n of [handler, ...nodes.slice(catchStart)])
            edge(n, fin.entry);
        }
      }
      if (fin) {
        finallyStack.pop();
        // exception in try with no catch (or escaping) reaches finally
        for (const n of tryNodes) edge(n, fin.entry);
        if (tryRes.next) edge(tryRes.next, fin.entry);
        if (catchRes?.next) edge(catchRes.next, fin.entry);
        const finRes = buildStmt(stmt.finallyBlock, fin.entry, exitNode);
        if (finRes.next) edge(finRes.next, fin.exit);
        // normal completion continues after; an in-flight exception/return
        // continues outward (function exit; outer handlers see these nodes
        // through their own try ranges).
        const normal = Boolean(tryRes.next || catchRes?.next);
        if (normal) edge(fin.exit, after);
        edge(fin.exit, exitNode);
      } else {
        if (tryRes.next) edge(tryRes.next, after);
        if (catchRes?.next) edge(catchRes.next, after);
      }
      return {
        next: after.predecessors.length ? after : null,
        terminated: !after.predecessors.length,
      };
    }

    if (ts.isExportAssignment(stmt)) {
      const n = mkNode("expr", locOf(stmt, stmt.getSourceFile(), root));
      edge(incoming, n);
      walkExpr(stmt.expression, n);
      return { next: n, terminated: false };
    }
    if (ts.isDebuggerStatement(stmt))
      return { next: incoming, terminated: false };
    unsupported(ts.SyntaxKind[stmt.kind]);
  }

  const entry = mkNode("entry", locOf(fnNode, fnNode.getSourceFile(), root));
  const exit = mkNode("exit", locOf(fnNode, fnNode.getSourceFile(), root));

  // parameters are definitions at entry
  if (fnNode.parameters) {
    for (const [pIndex, p] of fnNode.parameters.entries()) {
      const m = mark(entry);
      if (p.initializer) {
        conditionally(() => walkExpr(p.initializer, entry));
      }
      const firstDef = defs.length;
      addDef(p.name, entry, "parameter", collect(entry, m));
      const parameterDefs = defs
        .slice(firstDef)
        .filter((d) => d.kind === "parameter");
      paramDefs.push({
        index: pIndex,
        rest: Boolean(p.dotDotDotToken),
        objectLike: isObjectLike(p.name),
        defIds: parameterDefs.map((d) => d.id),
        symbolIds: parameterDefs.map((d) => d.symbolId),
      });
    }
  }

  // var binds in the containing region before execution, even if the
  // declaration is nested in a conditional or never reached. Initializers
  // remain ordinary ordered writes. A parameter sharing that symbol wins.
  const hoisted = new Set(paramDefs.flatMap((p) => p.symbolIds));
  const hoistBinding = (name) => {
    spend();
    if (ts.isIdentifier(name)) {
      const sid = stableSymbolId(checker.getSymbolAtLocation(name), root);
      if (sid && !hoisted.has(sid)) {
        hoisted.add(sid);
        addDef(name, entry, "hoisted-var");
      }
    } else if (
      ts.isObjectBindingPattern(name) ||
      ts.isArrayBindingPattern(name)
    ) {
      for (const el of name.elements)
        if (ts.isBindingElement(el)) hoistBinding(el.name);
    }
  };
  const hoist = (node, depth = 0) => {
    spend();
    if (depth > 256) throw new LimitError("syntax-depth", fnId);
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (
      ts.isVariableDeclarationList(node) &&
      !(node.flags & ts.NodeFlags.BlockScoped)
    )
      for (const decl of node.declarations) hoistBinding(decl.name);
    ts.forEachChild(node, (child) => hoist(child, depth + 1));
  };
  if (bodyNode) hoist(bodyNode);

  if (bodyNode) {
    if (ts.isBlock(bodyNode) || ts.isSourceFile(bodyNode)) {
      const r = buildStmtList(bodyNode.statements, entry, exit);
      if (r.next) edge(r.next, exit);
    } else {
      // arrow with expression body: return expr
      const ret = mkNode(
        "return",
        locOf(bodyNode, bodyNode.getSourceFile(), root),
      );
      edge(entry, ret);
      const mRet = mark(ret);
      walkExpr(bodyNode, ret);
      returns.push({
        node: ret.id,
        mayCarryClosure: isObjectLike(bodyNode),
        ...collect(ret, mRet),
      });
      ret.terminator = true;
      edge(ret, exit);
    }
  } else {
    edge(entry, exit);
  }

  // Flow-insensitive may-alias classes (union-find over syntactic aliases).
  // A write through one member is a conditional write through every member.
  const parent = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  for (const a of aliases)
    if (a.kind === "identifier") {
      spend();
      parent.set(find(a.target), find(a.source));
    }
  const directClassOf = new Map(
    [...parent.keys()].map((sym) => [sym, find(sym)]),
  );
  for (const a of aliases)
    if (a.kind === "field") {
      spend();
      parent.set(find(a.target), find(a.source));
    }
  const classes = new Map();
  for (const sym of parent.keys()) {
    const r = find(sym);
    if (!classes.has(r)) classes.set(r, []);
    classes.get(r).push(sym);
  }
  for (const list of classes.values()) list.sort();
  const classOf = (sym) => (parent.has(sym) ? classes.get(find(sym)) : [sym]);

  const byDefId = new Map(defs.map((d) => [d.id, d]));
  for (const n of nodes) {
    const rebuilt = [];
    for (const ev of n.events) {
      rebuilt.push(ev);
      const d = ev.def && byDefId.get(ev.def);
      if (!d || !d.baseSymbolId) continue;
      if (d.kind !== "property-write" && d.kind !== "call-effect") continue;
      for (const m of classOf(d.baseSymbolId)) {
        spend();
        if (m === d.baseSymbolId) continue;
        const direct =
          directClassOf.has(m) &&
          directClassOf.get(m) === directClassOf.get(d.baseSymbolId);
        const propertyName = direct ? d.propertyName : "*";
        if (defs.length >= limits.maxDefinitionsPerFunction)
          throw new LimitError("definitions", fnId);
        const copy = {
          ...d,
          id: `${fnId}:d${defSeq++}`,
          symbolId: `${m}.${propertyName}`,
          propertyName,
          propertyPath: direct ? d.propertyPath : [null],
          baseSymbolId: m,
          conditional: true,
          viaAlias: d.baseSymbolId,
          activeFrom: d.id,
        };
        delete copy.effect;
        defs.push(copy);
        byDefId.set(copy.id, copy);
        n.defs.push(copy.id);
        rebuilt.push({ def: copy.id });
      }
    }
    n.events = rebuilt;
  }
  return {
    entry: entry.id,
    exit: exit.id,
    nodes,
    defs,
    uses,
    aliases,
    calls,
    returns,
    paramDefs,
    limitations: [...limitations],
    aliasClasses: [...classes.values()].filter((c) => c.length > 1),
  };
}

/* ------------------------------------------------------------------ */
/* Reaching definitions solver                                         */
/* ------------------------------------------------------------------ */

function isActive(def, defsById) {
  if (def.activeFrom) return isActive(defsById.get(def.activeFrom), defsById);
  return def.active !== false;
}

function solveReachingDefs(cfg, limits, spend) {
  const byId = new Map(cfg.nodes.map((n) => [n.id, n]));
  const defsById = new Map(cfg.defs.map((d) => [d.id, d]));
  const active = new Set(
    cfg.defs.filter((d) => isActive(d, defsById)).map((d) => d.id),
  );
  for (const n of cfg.nodes) {
    n.in = new Set();
    n.out = new Set();
  }
  // Exclude disconnected nodes even when they have their own GEN set.
  const reachable = new Set([cfg.entry]);
  for (const id of reachable) {
    spend();
    for (const next of byId.get(id).successors) reachable.add(next);
  }
  const transfer = (state, def) => {
    if (!active.has(def)) return;
    const d = defsById.get(def);
    if (d.baseSymbolId !== undefined) return;
    if (d.conditional) {
      // conditional / may-writes never kill earlier definitions
      state.add(def);
      return;
    }
    const rebinding = d.kind !== "property-write" && d.kind !== "call-effect";
    for (const id of state) {
      spend();
      const o = defsById.get(id);
      if (o.symbolId === d.symbolId) state.delete(id);
      // reassignment (not mutation) of a binding resets its heap paths
      else if (rebinding && o.baseSymbolId === d.symbolId) state.delete(id);
    }
    state.add(def);
  };
  let changed = true;
  let iterations = 0;
  while (changed && iterations < limits.maxIterations) {
    changed = false;
    iterations++;
    let entries = 0;
    for (const n of cfg.nodes) {
      if (!reachable.has(n.id)) continue;
      spend();
      const input = new Set();
      for (const pid of n.predecessors) {
        if (!reachable.has(pid)) continue;
        for (const id of byId.get(pid).out) {
          spend();
          input.add(id);
        }
      }
      spend(input.size);
      const output = new Set(input);
      for (const event of n.events) if (event.def) transfer(output, event.def);
      entries += input.size + output.size;
      if (entries > limits.maxStateEntries)
        throw new LimitError("state-entries");
      if (!setsEqual(n.in, input)) {
        n.in = input;
        changed = true;
      }
      if (!setsEqual(n.out, output)) {
        n.out = output;
        changed = true;
      }
    }
  }
  if (changed) return { converged: false, iterations, flow: [] };
  // Replay ordered events so a use in the same statement sees only definitions
  // that precede it, including multiple declarations and compound assignments.
  const usesById = new Map(cfg.uses.map((u) => [u.id, u]));
  const flow = [];
  for (const n of cfg.nodes) {
    if (!reachable.has(n.id)) continue;
    spend(n.in.size);
    const state = new Set(n.in);
    for (const event of n.events) {
      if (event.def) transfer(state, event.def);
      else if (event.use) {
        const use = usesById.get(event.use);
        for (const id of state) {
          spend();
          const d = defsById.get(id);
          let via = null;
          if (d.symbolId === use.symbolId) via = "reaching";
          if (!via) continue;
          if (flow.length >= limits.maxEdges) throw new LimitError("edges");
          flow.push({ def: id, use: use.id, via });
        }
      }
    }
  }
  const heap = solveHeap(cfg, reachable, limits, spend);
  if (flow.length + heap.flow.length > limits.maxEdges)
    throw new LimitError("edges");
  return {
    converged: true,
    iterations: Math.max(iterations, heap.iterations),
    flow: [...flow, ...heap.flow],
    reachable,
    heapWrites: heap.writes,
  };
}

// Allocation-site and field identities, joined over the same CFG. A pointer
// records a binding/field's possible object identity; a heap fact records a
// write to an address, independent of the name used to reach that address.
function solveHeap(cfg, reachable, limits, spend) {
  const defs = new Map(cfg.defs.map((d) => [d.id, d]));
  const refs = new Map(cfg.uses.map((u) => [u.id, u]));
  const relevant = new Set();
  const aliasesByOrigin = new Map();
  for (const d of cfg.defs) {
    if (d.baseSymbolId !== undefined) relevant.add(d.baseSymbolId);
    for (const source of d.aliasSources ??
      (d.aliasSource ? [d.aliasSource] : [])) {
      relevant.add(source.symbol);
      if (d.baseSymbolId === undefined) relevant.add(d.symbolId);
    }
    if (d.activeFrom) {
      if (!aliasesByOrigin.has(d.activeFrom))
        aliasesByOrigin.set(d.activeFrom, []);
      aliasesByOrigin.get(d.activeFrom).push(d);
    }
  }
  for (const u of cfg.uses)
    if (u.baseSymbolId !== undefined) relevant.add(u.baseSymbolId);
  if (!relevant.size) return { flow: [], iterations: 0, writes: new Map() };
  const interned = new Map();
  const intern = (fact) => {
    const key = JSON.stringify(fact);
    if (!interned.has(key)) {
      if (interned.size >= limits.maxHeapFacts)
        throw new LimitError("heap-facts");
      interned.set(key, fact);
    }
    return interned.get(key);
  };
  const unique = (values) => [
    ...new Map(values.map((v) => [JSON.stringify(v), v])).values(),
  ];
  const append = (addr, part) =>
    addr.includes(null)
      ? addr
      : addr.length > limits.maxHeapPathDepth
        ? [...addr.slice(0, limits.maxHeapPathDepth), null]
        : [...addr, part];
  const exact = (a, b) =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  const pointer = (state, symbol) => {
    const addresses = [];
    for (const f of state) {
      spend();
      if (f.kind === "pointer" && f.symbol === symbol)
        addresses.push(f.address);
    }
    return addresses.length ? addresses : [["symbol:" + symbol]];
  };
  const atField = (state, slot) => {
    const addresses = [];
    for (const f of state) {
      spend();
      if (f.kind === "field" && exact(f.slot, slot)) addresses.push(f.address);
    }
    return addresses.length ? addresses : [slot];
  };
  const addressOf = (state, symbol, parts, readValue) => {
    let addresses = pointer(state, symbol);
    for (const [i, part] of parts.entries()) {
      addresses = unique(
        addresses.flatMap((a) => {
          const slot = append(a, part);
          return part !== null && (i < parts.length - 1 || readValue)
            ? atField(state, slot)
            : [slot];
        }),
      );
      spend(addresses.length);
      if (addresses.length > limits.maxHeapFacts)
        throw new LimitError("heap-addresses");
    }
    return addresses;
  };
  // An allocation site revisited by a loop can denote multiple live objects.
  // Weak heap updates in regions with loops avoid killing an earlier instance.
  const loopRegion = cfg.nodes.some((n) => n.kind === "loop-header");
  const seed = new Set(
    [...relevant].map((symbol) =>
      intern({ kind: "pointer", symbol, address: ["symbol:" + symbol] }),
    ),
  );
  const writes = new Map();
  const valuesOf = (state, d) => {
    const sources = d.aliasSources ?? (d.aliasSource ? [d.aliasSource] : []);
    const addresses = sources.flatMap((src) =>
      addressOf(state, src.symbol, src.path, true),
    );
    if (!sources.length || d.aliasMayAllocate)
      addresses.push(["definition:" + d.id]);
    return unique(addresses);
  };
  const assign = (state, d, record) => {
    if (!isActive(d, defs) || d.activeFrom) return;
    if (d.baseSymbolId === undefined) {
      if (!relevant.has(d.symbolId)) return;
      const next = valuesOf(state, d);
      if (!d.conditional)
        for (const fact of state) {
          spend();
          if (fact.kind === "pointer" && fact.symbol === d.symbolId)
            state.delete(fact);
        }
      for (const address of next)
        state.add(intern({ kind: "pointer", symbol: d.symbolId, address }));
      return;
    }
    const parts = d.propertyPath ?? [null];
    const slots = addressOf(state, d.baseSymbolId, parts, false);
    const strong =
      !loopRegion &&
      !d.conditional &&
      slots.length === 1 &&
      !slots[0].includes(null) &&
      d.kind === "property-write";
    if (record) writes.set(d.id, slots);
    for (const slot of slots) {
      // The write may replace an object-valued field. Keep the previous field
      // address on weak updates so earlier aliases remain possible.
      const previous = atField(state, slot);
      const values = valuesOf(state, d);
      if (strong)
        for (const fact of state) {
          spend();
          if (fact.kind === "heap" && exact(slot, fact.address))
            state.delete(fact);
          if (fact.kind === "field" && exact(slot, fact.slot))
            state.delete(fact);
        }
      state.add(intern({ kind: "heap", def: d.id, address: slot }));
      // Unknown calls/keys are weak wildcard mutations, not exact rebindings.
      if (
        (d.kind === "property-write" || d.kind === "capture-effect") &&
        !slot.includes(null)
      ) {
        for (const address of strong
          ? values
          : unique([...previous, ...values]))
          state.add(intern({ kind: "field", slot, address }));
      }
      // Legacy alias definitions remain in the report; they participate in
      // flow only when the alias actually points at the written object here.
      for (const copy of aliasesByOrigin.get(d.id) ?? []) {
        spend();
        const copySlots = addressOf(
          state,
          copy.baseSymbolId,
          copy.propertyPath ?? [null],
          false,
        );
        if (copySlots.some((a) => pathOverlaps(a, slot)))
          state.add(intern({ kind: "heap", def: copy.id, address: slot }));
      }
    }
  };
  const ins = new Map(),
    outs = new Map();
  for (const n of cfg.nodes) {
    ins.set(n.id, new Set());
    outs.set(n.id, new Set());
  }
  let changed = true,
    iterations = 0;
  while (changed && iterations < limits.maxIterations) {
    changed = false;
    iterations++;
    let entries = 0;
    for (const n of cfg.nodes) {
      if (!reachable.has(n.id)) continue;
      const input = new Set(n.id === cfg.entry ? seed : []);
      const predecessors = n.predecessors
        .filter((pred) => reachable.has(pred))
        .map((pred) => outs.get(pred));
      for (const pred of predecessors)
        for (const f of pred) {
          spend();
          input.add(f);
        }
      // An absent field pointer means the original symbolic field object.
      // Preserve that path at joins where only one predecessor replaced it.
      const fieldSlots = unique(
        [...input].filter((f) => f.kind === "field").map((f) => f.slot),
      );
      if (predecessors.length > 1)
        for (const slot of fieldSlots) {
          for (const pred of predecessors) {
            let present = false;
            for (const f of pred) {
              spend();
              if (f.kind === "field" && exact(f.slot, slot)) {
                present = true;
                break;
              }
            }
            if (!present) {
              input.add(intern({ kind: "field", slot, address: slot }));
              break;
            }
          }
        }
      const output = new Set(input);
      for (const ev of n.events)
        if (ev.def) assign(output, defs.get(ev.def), false);
      entries += input.size + output.size;
      if (entries > limits.maxStateEntries)
        throw new LimitError("heap-state-entries");
      if (!setsEqual(ins.get(n.id), input)) {
        ins.set(n.id, input);
        changed = true;
      }
      if (!setsEqual(outs.get(n.id), output)) {
        outs.set(n.id, output);
        changed = true;
      }
    }
  }
  if (changed) throw new LimitError("heap-iterations");
  const flow = [];
  for (const n of cfg.nodes) {
    if (!reachable.has(n.id)) continue;
    const state = new Set(ins.get(n.id));
    for (const ev of n.events) {
      if (ev.def) {
        assign(state, defs.get(ev.def), true);
        continue;
      }
      const use = refs.get(ev.use);
      if (
        !use ||
        use.baseOfAccess ||
        (use.kind !== "property-read" && use.kind !== "read")
      )
        continue;
      const symbol = use.baseSymbolId ?? use.symbolId;
      if (!relevant.has(symbol)) continue;
      const parts = use.propertyPath ?? [];
      const slots = addressOf(state, symbol, parts, false);
      const addresses = addressOf(state, symbol, parts, true);
      const emitted = new Set();
      for (const fact of state) {
        spend();
        if (fact.kind !== "heap" || emitted.has(fact.def)) continue;
        // Parent object writes can reach nested reads; sibling fields cannot.
        if (
          !addresses.some((a) => pathOverlaps(a, fact.address)) &&
          !slots.some(
            (a) =>
              pathContains(fact.address, a) ||
              (fact.address.includes(null) && pathOverlaps(a, fact.address)),
          )
        )
          continue;
        // A copied alias fact is useful for its named binding only. The
        // original source fact remains available to aliases created later.
        const d = defs.get(fact.def);
        if (d.activeFrom && d.baseSymbolId !== symbol) continue;
        if (flow.length >= limits.maxEdges) throw new LimitError("edges");
        emitted.add(fact.def);
        flow.push({ def: fact.def, use: use.id, via: "heap" });
      }
    }
  }
  return { flow, iterations, writes };
}

/* ------------------------------------------------------------------ */
/* Program walk                                                        */
/* ------------------------------------------------------------------ */

function functionName(fnNode) {
  if (fnNode.name && ts.isIdentifier(fnNode.name)) return fnNode.name.text;
  // Try parent name for arrow/function expression
  if (
    fnNode.parent &&
    ts.isVariableDeclaration(fnNode.parent) &&
    ts.isIdentifier(fnNode.parent.name)
  ) {
    return fnNode.parent.name.text;
  }
  return "<anonymous>";
}

function fnId(fnNode, root) {
  const sf = fnNode.getSourceFile();
  const loc = locOf(fnNode, sf, root);
  return `${loc.file}:${loc.line}:${loc.column}`;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export function analyzeDataFlow(program, options = {}) {
  const limits = { ...LIMITS, ...(options.limits || {}) };
  for (const [key, value] of Object.entries(limits)) {
    if (
      !Object.hasOwn(LIMITS, key) ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > LIMITS[key]
    )
      throw new Error("Invalid data-flow limit: " + key);
  }
  const root = path.resolve(options.rootDir || process.cwd());
  const checker = program.getTypeChecker();
  const result = {
    version: 1,
    generatedBy: "cleanser/data-flow",
    limitations: [],
    functions: [],
    nodes: [],
    definitions: [],
    references: [],
    flow: [],
    aliases: [],
    calls: [],
    unresolved: [],
    stats: {
      functions: 0,
      definitions: 0,
      references: 0,
      flowEdges: 0,
      aliases: 0,
      iterationsMax: 0,
      converged: true,
      interproceduralEdges: 0,
    },
  };
  let work = 0;
  const spend = (count = 1) => {
    work += count;
    if (work > limits.maxWork) throw new LimitError("work");
  };
  const sourceFiles = program
    .getSourceFiles()
    .filter(
      (sf) =>
        !sf.isDeclarationFile &&
        relPath(sf.fileName, root) !== null &&
        !program.isSourceFileDefaultLibrary?.(sf) &&
        !program.isSourceFileFromExternalLibrary?.(sf),
    )
    .sort((a, b) =>
      compare(relPath(a.fileName, root), relPath(b.fileName, root)),
    );
  const accepted = [];
  const summaries = new Map();
  const skip = (message) => {
    if (!result.limitations.includes(message)) result.limitations.push(message);
    result.stats.converged = false;
  };
  try {
    for (const sf of sourceFiles) {
      spend();
      if (program.getSyntacticDiagnostics(sf).length) {
        skip("invalid-syntax: " + relPath(sf.fileName, root));
        continue;
      }
      const collect = (node, depth = 0) => {
        spend();
        if (depth > 256) throw new LimitError("syntax-depth");
        if (ts.isSourceFile(node) || (ts.isFunctionLike(node) && node.body)) {
          if (accepted.length >= limits.maxFunctions)
            throw new LimitError("function-count");
          accepted.push(node);
        }
        ts.forEachChild(node, (child) => collect(child, depth + 1));
      };
      const first = accepted.length;
      try {
        collect(sf);
      } catch (error) {
        if (error instanceof LimitError && error.kind === "syntax-depth")
          accepted.length = first;
        throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    skip(
      error.kind === "function-count"
        ? "function-count-limited"
        : "collection-skipped: " + error.kind,
    );
  }
  // ---- pass 1: build every function's CFG ------------------------------
  const built = [];
  const builtByNode = new Map();
  const totals = { nodes: 0, defs: 0, uses: 0, aliases: 0, calls: 0 };
  const budgets = {
    nodes: limits.maxTotalNodes,
    defs: limits.maxTotalDefinitions,
    uses: limits.maxTotalReferences,
    aliases: limits.maxAliases,
    calls: limits.maxCalls,
  };
  for (const fn of accepted) {
    const id = fnId(fn, root) + (ts.isSourceFile(fn) ? ":file" : "");
    const loc = locOf(fn, fn.getSourceFile(), root);
    const name = ts.isSourceFile(fn) ? "<top-level>" : functionName(fn);
    try {
      const cfg = buildFunctionCfg(
        fn,
        ts.isSourceFile(fn) ? fn : fn.body,
        checker,
        root,
        id,
        limits,
        spend,
      );
      for (const limitation of cfg.limitations) skip(limitation + ": " + id);
      if (
        Object.keys(totals).some(
          (key) => totals[key] + cfg[key].length > budgets[key],
        )
      ) {
        skip("total-build-limit-reached: " + id);
        continue;
      }
      for (const key of Object.keys(totals)) totals[key] += cfg[key].length;
      const entry = {
        fn,
        id,
        loc,
        name,
        cfg,
        solved: null,
        dirty: true,
        defsById: new Map(cfg.defs.map((d) => [d.id, d])),
      };
      built.push(entry);
      builtByNode.set(fn, entry);
    } catch (error) {
      if (!(error instanceof LimitError)) throw error;
      skip("function-skipped: " + id + " (" + error.kind + ")");
      if (error.kind === "work") break;
    }
  }

  // ---- pass 2: resolve static call targets for recorded calls ----------
  const callByKey = new Map();
  // A compatible call signature alone is insufficient: a callback or mutable
  // binding may have that type but point to a different implementation.
  const writtenSymbols = new Set(
    built.flatMap((b) =>
      b.cfg.defs
        .filter((d) => d.kind === "assignment" && d.baseSymbolId === undefined)
        .map((d) => d.symbolId),
    ),
  );
  const resolveTarget = (node, has) => {
    const seen = new Set();
    let expr = node.expression;
    for (let depth = 0; depth < 64; depth++) {
      spend();
      while (
        ts.isParenthesizedExpression(expr) ||
        ts.isAsExpression(expr) ||
        ts.isNonNullExpression(expr)
      )
        expr = expr.expression;
      if (has(expr)) return expr;
      let symbol;
      if (ts.isIdentifier(expr)) symbol = checker.getSymbolAtLocation(expr);
      else if (
        ts.isPropertyAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        checker
          .getSymbolAtLocation(expr.expression)
          ?.declarations?.some(ts.isNamespaceImport)
      )
        symbol = checker.getSymbolAtLocation(expr.name);
      else return undefined;
      if (symbol?.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      if (
        !symbol ||
        seen.has(symbol) ||
        writtenSymbols.has(stableSymbolId(symbol, root))
      )
        return undefined;
      seen.add(symbol);
      const decls = symbol.declarations ?? [];
      const implementation = decls.find(
        (d) =>
          (ts.isFunctionDeclaration(d) || ts.isFunctionExpression(d)) && has(d),
      );
      if (implementation) return implementation;
      const decl = symbol.valueDeclaration ?? decls[0];
      if (
        decl &&
        ts.isVariableDeclaration(decl) &&
        decl.initializer &&
        decl.parent.flags & ts.NodeFlags.Const
      )
        expr = decl.initializer;
      else if (
        decl &&
        ts.isBindingElement(decl) &&
        !decl.dotDotDotToken &&
        !decl.initializer &&
        ts.isObjectBindingPattern(decl.parent) &&
        ts.isVariableDeclaration(decl.parent.parent)
      ) {
        const vd = decl.parent.parent;
        const init = vd.initializer;
        const name = decl.propertyName ?? decl.name;
        if (
          !(vd.parent.flags & ts.NodeFlags.Const) ||
          !init ||
          !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))
        )
          return undefined;
        const valueExpr = unwrapExpression(init);
        if (ts.isObjectLiteralExpression(valueExpr)) {
          if (
            valueExpr.properties.some(
              (p) =>
                ts.isSpreadAssignment(p) || ts.isComputedPropertyName(p.name),
            )
          )
            return undefined;
          const prop = valueExpr.properties
            .filter(
              (p) =>
                p.name &&
                (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) &&
                p.name.text === name.text,
            )
            .at(-1);
          if (!prop) return undefined;
          if (ts.isPropertyAssignment(prop)) {
            expr = prop.initializer;
            continue;
          }
          if (ts.isShorthandPropertyAssignment(prop)) {
            const actual = checker.getShorthandAssignmentValueSymbol(prop);
            if (!actual || writtenSymbols.has(stableSymbolId(actual, root)))
              return undefined;
            const decl = actual.valueDeclaration;
            if (decl && has(decl)) return decl;
            if (
              decl &&
              ts.isVariableDeclaration(decl) &&
              decl.initializer &&
              decl.parent.flags & ts.NodeFlags.Const
            ) {
              expr = decl.initializer;
              continue;
            }
          }
          if (ts.isMethodDeclaration(prop) && has(prop)) return prop;
          return undefined;
        }
        if (
          !ts.isIdentifier(init) ||
          !checker
            .getSymbolAtLocation(init)
            ?.declarations?.some(ts.isNamespaceImport)
        )
          return undefined;
        let exported = checker.getTypeAtLocation(init).getProperty(name.text);
        if (exported?.flags & ts.SymbolFlags.Alias)
          exported = checker.getAliasedSymbol(exported);
        if (!exported || writtenSymbols.has(stableSymbolId(exported, root)))
          return undefined;
        const target = exported.declarations?.find(
          (d) => ts.isFunctionDeclaration(d) && has(d),
        );
        if (target) return target;
        const value = exported.valueDeclaration;
        if (
          value &&
          ts.isVariableDeclaration(value) &&
          value.initializer &&
          value.parent.flags & ts.NodeFlags.Const
        )
          expr = value.initializer;
        else return undefined;
      } else if (decl && ts.isExportAssignment(decl)) expr = decl.expression;
      else return undefined;
    }
    return undefined;
  };
  const isNew = (rec) => ts.isNewExpression(rec.node);
  let interFailed = null;
  try {
    for (const b of built) {
      for (const rec of b.cfg.calls) {
        spend();
        const target = resolveTarget(rec.node, (d) => builtByNode.has(d));
        rec.caller = b;
        rec.namespaceCall = Boolean(
          rec.receiver &&
          checker
            .getSymbolAtLocation(rec.node.expression.expression)
            ?.declarations?.some(ts.isNamespaceImport),
        );
        rec.callee = target ? builtByNode.get(target) : null;
        if (callByKey.size >= limits.maxCalls) throw new LimitError("calls");
        callByKey.set(rec.key, rec);
      }
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    interFailed = error.kind;
  }

  // Direct static calls execute the callee's possible captured writes at
  // this call site. Read candidates are placed before writes so the summary
  // can trace captured input through the caller's own reaching definitions.
  // Escaping closures and unknown calls still require flow-insensitive edges.
  const localSymbols = new Map();
  const externalReads = new Map();
  const externalWrites = new Map();
  const captureActivations = [];
  try {
    if (!interFailed) {
      for (const b of built) {
        const local = new Set();
        const reads = new Map();
        const writes = new Map();
        const nodes = new Map(b.cfg.nodes.map((n) => [n.id, n]));
        const reachable = new Set([b.cfg.entry]);
        for (const id of reachable) {
          spend();
          for (const next of nodes.get(id).successors) reachable.add(next);
        }
        b.reachable = reachable;
        for (const u of b.cfg.uses) {
          spend();
          if (!u.external) local.add(u.baseSymbolId ?? u.symbolId);
          else if (reachable.has(u.nodeId) && u.kind === "read")
            reads.set(u.symbolId, u);
        }
        for (const d of b.cfg.defs) {
          spend();
          if (!d.external && !d.viaAlias && !d.effect)
            local.add(d.baseSymbolId ?? d.symbolId);
          else if (d.external && !d.viaAlias && reachable.has(d.nodeId))
            writes.set(d.id, d);
        }
        localSymbols.set(b.id, local);
        externalReads.set(b.id, reads);
        externalWrites.set(b.id, writes);
      }
      // Each original write and each read symbol can enter a region at most
      // once. Do not propagate through the region that owns the binding.
      let changed = true;
      while (changed) {
        changed = false;
        for (const b of built)
          for (const rec of b.cfg.calls) {
            spend();
            if (!rec.callee || !b.reachable.has(rec.nodeId)) continue;
            const local = localSymbols.get(b.id);
            for (const [key, u] of externalReads.get(rec.callee.id)) {
              spend();
              if (!local.has(u.symbolId) && !externalReads.get(b.id).has(key)) {
                externalReads.get(b.id).set(key, u);
                changed = true;
              }
            }
            for (const [key, d] of externalWrites.get(rec.callee.id)) {
              spend();
              if (
                !local.has(d.baseSymbolId ?? d.symbolId) &&
                !externalWrites.get(b.id).has(key)
              ) {
                externalWrites.get(b.id).set(key, d);
                changed = true;
              }
            }
          }
      }
      for (const b of built) {
        const local = localSymbols.get(b.id);
        for (const n of b.cfg.nodes) {
          const events = [];
          for (const ev of n.events) {
            events.push(ev);
            const rec = ev.call && callByKey.get(ev.call);
            if (!rec?.callee || !b.reachable.has(n.id)) continue;
            rec.captureReads = [];
            const location = locOf(rec.node, rec.node.getSourceFile(), root);
            for (const u of externalReads.get(rec.callee.id).values()) {
              spend();
              if (
                b.cfg.uses.length >= limits.maxDefinitionsPerFunction ||
                totals.uses >= limits.maxTotalReferences
              )
                throw new LimitError("capture-references");
              const read = {
                id: b.id + ":capture-u" + b.cfg.uses.length,
                symbolId: u.symbolId,
                kind: "read",
                external: !local.has(u.symbolId),
                captureCall: rec.key,
                argChain: rec.chain,
                location,
                nodeId: n.id,
              };
              totals.uses++;
              b.cfg.uses.push(read);
              n.uses.push(read.id);
              events.push({ use: read.id });
              rec.captureReads.push(read);
            }
            for (const d of externalWrites.get(rec.callee.id).values()) {
              spend();
              if (
                b.cfg.defs.length >= limits.maxDefinitionsPerFunction ||
                totals.defs >= limits.maxTotalDefinitions
              )
                throw new LimitError("capture-definitions");
              spend(rec.argUses.length + rec.captureReads.length);
              const write = {
                id: b.id + ":capture-d" + b.cfg.defs.length,
                symbolId: d.symbolId,
                kind: "capture-effect",
                conditional: true,
                external: !local.has(d.baseSymbolId ?? d.symbolId),
                ...(d.baseSymbolId !== undefined
                  ? {
                      baseSymbolId: d.baseSymbolId,
                      propertyName: d.propertyName,
                      propertyPath: d.propertyPath,
                    }
                  : {}),
                captureCall: rec.key,
                ...(d.active === false ? { active: false } : {}),
                // Captured writes may depend on the passed arguments or any
                // captured input read by the callee. Deliberately weak.
                sources: [
                  ...rec.argUses,
                  ...rec.captureReads.map((u) => u.id),
                ].map((use) => ({ use, chain: [] })),
                calls: [],
                location,
                nodeId: n.id,
              };
              totals.defs++;
              b.cfg.defs.push(write);
              b.defsById.set(write.id, write);
              n.defs.push(write.id);
              events.push({ def: write.id });
              rec.captureWrites ??= [];
              rec.captureWrites.push({ from: d.id, to: write.id });
              if (d.active === false)
                captureActivations.push({ caller: b, origin: d, write });
            }
          }
          n.events = events;
        }
      }
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    interFailed = error.kind;
  }

  // ---- pass 3: interprocedural summaries by monotone fixed point -------
  // Per function: which parameters may flow to the return value, may be
  // mutated, or may escape. Effects of calls (callee mutation of object
  // arguments) are modelled as conditional heap writes that are activated
  // when a summary (or an unknown callee) says they may happen.
  const state = new Map(
    built.map((b) => [
      b.id,
      {
        toReturn: new Set(),
        mutated: new Set(),
        escapes: new Set(),
        freeReturns: new Set(),
      },
    ]),
  );
  const paramFor = (callee, index) => {
    const params = callee.cfg.paramDefs;
    const exact = params.find((p) => p.index === index && !p.rest);
    if (exact) return exact;
    return params.find((p) => p.rest && p.index <= index) ?? null;
  };
  const argumentTargets = (rec, callee, index) => {
    spend(rec.args.length + callee.cfg.paramDefs.length);
    const firstSpread = rec.args.findIndex((a) => a.spread);
    if (firstSpread === -1 || index < firstSpread)
      return [paramFor(callee, index)].filter(Boolean);
    const minimum = rec.args.slice(0, index).filter((a) => !a.spread).length;
    return callee.cfg.paramDefs.filter((p) => p.index >= minimum || p.rest);
  };
  const argMaps = (rec, callee, set) => (i) =>
    argumentTargets(rec, callee, i).some((p) => set.has(p.index));
  const callPasses = (chain) => {
    for (let k = chain.length - 1; k >= 0; k--) {
      spend();
      const hash = chain[k].lastIndexOf("#");
      const rec = callByKey.get(chain[k].slice(0, hash));
      const idx = Number(chain[k].slice(hash + 1));
      if (!rec || !rec.callee || isNew(rec)) continue; // unknown: may flow
      if (!argMaps(rec, rec.callee, state.get(rec.callee.id).toReturn)(idx))
        return false;
    }
    return true;
  };
  const valueSources = (item) => {
    const sources = (item.sources ?? [])
      .filter((src) => callPasses(src.chain))
      .map((src) => src.use);
    for (const c of item.calls ?? []) {
      spend();
      if (!callPasses(c.chain)) continue;
      const rec = callByKey.get(c.call);
      if (!rec?.callee) continue;
      for (const read of rec.captureReads ?? []) {
        spend();
        if (state.get(rec.callee.id).freeReturns.has(read.symbolId))
          sources.push(read.id);
      }
    }
    return sources;
  };
  const captured = new Set();
  for (const b of built)
    for (const u of b.cfg.uses)
      if (u.external && u.kind === "read") captured.add(u.symbolId);
  const activateEffects = () => {
    let any = false;
    for (const b of built) {
      for (const rec of b.cfg.calls) {
        const set = rec.callee ? state.get(rec.callee.id).mutated : null;
        for (const [k, defId] of (rec.effectDefIds ?? []).entries()) {
          const d = b.defsById.get(defId);
          const idx = d.effect.index;
          const on =
            (idx === -1 && !rec.namespaceCall) || !rec.callee
              ? true
              : isNew(rec)
                ? true
                : argMaps(rec, rec.callee, set)(idx);
          if (on && d.active === false) {
            d.active = true;
            any = true;
            b.dirty = true;
          }
          void k;
        }
      }
    }
    for (const { caller, origin, write } of captureActivations) {
      spend();
      if (origin.active && write.active === false) {
        write.active = true;
        caller.dirty = true;
        any = true;
      }
    }
    return any;
  };
  const effectOf = (d, defsById) =>
    d.effect ??
    (d.activeFrom ? effectOf(defsById.get(d.activeFrom), defsById) : undefined);
  let writers = new Map();
  const indexWriters = () => {
    writers = new Map();
    for (const b of built)
      for (const d of b.cfg.defs) {
        spend();
        if (d.baseSymbolId === undefined || !isActive(d, b.defsById)) continue;
        if (!writers.has(d.baseSymbolId))
          writers.set(d.baseSymbolId, new Set());
        writers.get(d.baseSymbolId).add(b.id);
      }
  };
  const summarize = (b) => {
    const cfg = b.cfg;
    const defsById = b.defsById;
    const useToDefs = new Map();
    const link = (u, d) => {
      if (!useToDefs.has(u)) useToDefs.set(u, []);
      useToDefs.get(u).push(d);
    };
    for (const d of cfg.defs) {
      spend();
      if (!isActive(d, defsById)) continue;
      const effect = effectOf(d, defsById);
      if (effect) {
        const rec = callByKey.get(effect.call);
        spend(rec.argUses.length);
        for (const u of rec.argUses) link(u, d.id);
      }
      for (const u of valueSources(d)) link(u, d.id);
    }
    const defToUses = new Map();
    const usesById = new Map(cfg.uses.map((u) => [u.id, u]));
    for (const f of b.solved.flow) {
      spend();
      if (!defToUses.has(f.def)) defToUses.set(f.def, []);
      defToUses.get(f.def).push(f.use);
    }
    const returnUses = new Set();
    for (const r of cfg.returns)
      if (b.solved.reachable.has(r.node))
        for (const u of valueSources(r)) returnUses.add(u);
    const localDeclared = new Set(
      cfg.defs
        .filter((d) => d.kind === "declaration" || d.kind === "parameter")
        .map((d) => d.symbolId),
    );
    const sum = {
      toReturn: new Set(),
      mutated: new Set(),
      escapes: new Set(),
      freeReturns: new Set(),
    };
    // Walk backwards from the returned value to discover free variables
    // used by the return, rather than treating every captured variable as
    // a return dependency.
    const reaching = new Map();
    for (const f of b.solved.flow) {
      spend();
      if (!reaching.has(f.use)) reaching.set(f.use, []);
      reaching.get(f.use).push(f.def);
    }
    const seenReturnUses = new Set(returnUses);
    const seenReturnDefs = new Set();
    const returnQueue = [...returnUses];
    while (returnQueue.length) {
      spend();
      const uid = returnQueue.pop();
      const u = usesById.get(uid);
      if (u?.external) sum.freeReturns.add(u.baseSymbolId ?? u.symbolId);
      for (const did of reaching.get(uid) ?? []) {
        spend();
        if (seenReturnDefs.has(did)) continue;
        seenReturnDefs.add(did);
        for (const src of valueSources(defsById.get(did))) {
          if (seenReturnUses.has(src)) continue;
          seenReturnUses.add(src);
          returnQueue.push(src);
        }
      }
    }
    const classes = cfg.aliasClasses;
    const classOf = (sym) => classes.find((c) => c.includes(sym)) ?? [sym];
    for (const p of cfg.paramDefs) {
      const symbols = new Set(p.symbolIds.flatMap((x) => classOf(x)));
      // mutation: any active heap write based on the parameter or an alias,
      // here or in another function (closure) writing the same symbol
      for (const slots of b.solved.heapWrites?.values() ?? []) {
        spend(slots.length);
        if (
          slots.some((slot) =>
            p.defIds.some((id) => slot[0] === "definition:" + id),
          )
        )
          sum.mutated.add(p.index);
      }
      for (const sym of p.symbolIds)
        for (const fnId2 of writers.get(sym) ?? [])
          if (fnId2 !== b.id) sum.mutated.add(p.index);
      if (p.symbolIds.some((x) => captured.has(x))) {
        if (cfg.returns.some((r) => r.mayCarryClosure))
          sum.toReturn.add(p.index);
        sum.escapes.add(p.index);
      }
      const seenD = new Set(p.defIds);
      const seenU = new Set();
      const queue = [...p.defIds];
      while (queue.length) {
        spend();
        const dId = queue.pop();
        const d = defsById.get(dId);
        if (p.objectLike && d.external) sum.escapes.add(p.index);
        if (
          d.baseSymbolId !== undefined &&
          !localDeclared.has(d.baseSymbolId) &&
          d.id !== undefined &&
          !p.defIds.includes(d.id)
        )
          sum.escapes.add(p.index);
        for (const u of defToUses.get(dId) ?? []) {
          spend();
          if (seenU.has(u)) continue;
          seenU.add(u);
          if (returnUses.has(u)) {
            sum.toReturn.add(p.index);
            if (p.objectLike && !usesById.get(u).baseOfAccess)
              sum.escapes.add(p.index);
          }
          for (const d2 of useToDefs.get(u) ?? []) {
            spend();
            if (seenD.has(d2)) continue;
            seenD.add(d2);
            queue.push(d2);
          }
        }
      }
      // passing to an unknown callee or to a callee that lets it escape
      for (const rec of cfg.calls) {
        if (rec.receiver && symbols.has(rec.receiver) && !rec.namespaceCall)
          sum.escapes.add(p.index);
        for (const a of rec.args) {
          spend();
          if (!a.objectLike || !symbols.has(a.rootSymbol)) continue;
          if (!rec.callee) sum.escapes.add(p.index);
          else if (
            argMaps(rec, rec.callee, state.get(rec.callee.id).escapes)(a.index)
          )
            sum.escapes.add(p.index);
        }
      }
    }
    return sum;
  };
  let rounds = 0;
  let stable = false;
  try {
    if (!interFailed) activateEffects();
    while (!interFailed && rounds < limits.maxSummaryRounds) {
      rounds++;
      for (const b of built) {
        if (!b.dirty && b.solved) continue;
        try {
          b.solved = solveReachingDefs(b.cfg, limits, spend);
        } catch (error) {
          if (!(error instanceof LimitError)) throw error;
          b.solved = { converged: false, iterations: 0, flow: [] };
          b.failed = error.kind;
          if (error.kind === "work") break;
        }
        b.dirty = false;
      }
      indexWriters();
      let changed = false;
      for (const b of built) {
        if (!b.solved?.converged) {
          // fail closed: unknown function behaviour
          const st = state.get(b.id);
          for (const symbol of externalReads.get(b.id)?.keys() ?? []) {
            if (!st.freeReturns.has(symbol)) {
              st.freeReturns.add(symbol);
              changed = true;
            }
          }
          for (const p of b.cfg.paramDefs) {
            for (const set of [st.toReturn, st.mutated, st.escapes])
              if (!set.has(p.index)) {
                set.add(p.index);
                changed = true;
              }
          }
          continue;
        }
        const next = summarize(b);
        const cur = state.get(b.id);
        for (const key of ["toReturn", "mutated", "escapes", "freeReturns"]) {
          for (const v of next[key])
            if (!cur[key].has(v)) {
              cur[key].add(v);
              changed = true;
            }
        }
      }
      if (activateEffects()) changed = true;
      if (!changed) {
        stable = true;
        break;
      }
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    interFailed = error.kind;
  }
  if (interFailed) skip("interprocedural-skipped: " + interFailed);
  if (!stable && !interFailed) {
    skip("interprocedural-summaries-did-not-converge");
    for (const b of built) {
      for (const d of b.cfg.defs)
        if (d.kind === "call-effect" || d.kind === "capture-effect")
          d.active = true;
      b.dirty = true;
      const st = state.get(b.id);
      for (const symbol of externalReads.get(b.id)?.keys() ?? [])
        st.freeReturns.add(symbol);
      for (const p of b.cfg.paramDefs) {
        st.toReturn.add(p.index);
        st.mutated.add(p.index);
        st.escapes.add(p.index);
      }
    }
    for (const b of built) {
      try {
        b.solved = solveReachingDefs(b.cfg, limits, spend);
      } catch (error) {
        if (!(error instanceof LimitError)) throw error;
        b.solved = { converged: false, iterations: 0, flow: [] };
      }
    }
  }

  // ---- pass 4: emit ------------------------------------------------------
  for (const b of built) {
    const { fn, id, loc, name, cfg, solved } = b;
    if (!solved) {
      skip(
        "function-skipped: " + id + " (" + (interFailed ?? "unsolved") + ")",
      );
      continue;
    }
    if (!solved.converged)
      skip("did-not-converge: " + id + (b.failed ? " (" + b.failed + ")" : ""));
    const emitDefs = cfg.defs.filter((d) => isActive(d, b.defsById));
    if (
      result.nodes.length + cfg.nodes.length > limits.maxTotalNodes ||
      result.definitions.length + emitDefs.length >
        limits.maxTotalDefinitions ||
      result.references.length + cfg.uses.length > limits.maxTotalReferences ||
      result.flow.length + solved.flow.length > limits.maxEdges ||
      result.aliases.length + cfg.aliases.length > limits.maxAliases
    ) {
      skip("total-output-limit-reached");
      break;
    }
    const summary = {
      id,
      name,
      location: loc,
      entry: cfg.entry,
      exit: cfg.exit,
      nodeCount: cfg.nodes.length,
      definitionCount: emitDefs.length,
      referenceCount: cfg.uses.length,
      converged: solved.converged,
      iterations: solved.iterations,
    };
    result.functions.push(summary);
    summaries.set(fn, summary);
    for (const node of cfg.nodes)
      result.nodes.push({
        id: node.id,
        function: id,
        kind: node.kind,
        location: node.location,
        successors: node.successors,
      });
    result.stats.iterationsMax = Math.max(
      result.stats.iterationsMax,
      solved.iterations,
    );
    for (const d of emitDefs) {
      const { active, activeFrom, ...rest } = d;
      void active;
      void activeFrom;
      result.definitions.push({ ...rest, function: id });
    }
    for (const u of cfg.uses) {
      result.references.push({ ...u, function: id });
      if (u.external)
        result.unresolved.push({
          kind: "capture-edge",
          function: id,
          reference: u.id,
          symbol: u.symbolId,
          location: u.location,
        });
    }
    for (const f of solved.flow) result.flow.push({ ...f, function: id });
    for (const a of cfg.aliases) result.aliases.push({ ...a, function: id });
  }
  const failedInterprocedural = (reason) => ({
    version: 1,
    failed: reason,
    converged: false,
    summaryRounds: rounds,
    argumentEdges: [],
    returnEdges: [],
    captureEdges: [],
    effects: [],
    summaries: [],
    limitations: [
      "interprocedural analysis skipped: " + reason,
      "cross-function flow is incomplete",
    ],
  });
  try {
    result.interprocedural = interFailed
      ? failedInterprocedural(interFailed)
      : buildInterprocedural({
          built: built.filter((b) => summaries.has(b.fn)),
          state,
          callPasses,
          valueSources,
          argumentTargets,
          limits,
          skip,
          rounds,
          stable,
          spend,
        });
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    skip("interprocedural-skipped: " + error.kind);
    result.interprocedural = failedInterprocedural(error.kind);
  }
  result.stats.interproceduralEdges =
    result.interprocedural.argumentEdges.length +
    result.interprocedural.returnEdges.length +
    result.interprocedural.captureEdges.length +
    result.interprocedural.effects.filter((e) => e.kind === "capture-write")
      .length;

  // Report the same call records used by the solver. Skipped regions are
  // explicitly incomplete and cannot contribute dangling call endpoints.
  for (const b of built) {
    if (!summaries.has(b.fn)) continue;
    for (const rec of b.cfg.calls) {
      const target = rec.callee && summaries.get(rec.callee.fn);
      const call = {
        id: rec.key,
        location: locOf(rec.node, rec.node.getSourceFile(), root),
        argumentCount: rec.args.length,
        resolved: Boolean(target),
        targetFunction: target?.id ?? null,
        kind: "call",
      };
      result.calls.push(call);
      if (!target)
        result.unresolved.push({
          kind: "unknown-call",
          call: call.id,
          location: call.location,
          reason: "no-included-static-implementation",
        });
    }
  }
  result.stats.functions = result.functions.length;
  result.stats.definitions = result.definitions.length;
  result.stats.references = result.references.length;
  result.stats.flowEdges = result.flow.length;
  result.stats.aliases = result.aliases.length;
  if (result.unresolved.length)
    result.limitations.push("unresolved-relationships-present");
  return result;
}

/* ------------------------------------------------------------------ */
/* Interprocedural edges                                               */
/* ------------------------------------------------------------------ */

function buildInterprocedural(ctx) {
  const { built, state, callPasses, argumentTargets, limits, spend } = ctx;
  const out = {
    version: 1,
    converged: ctx.stable,
    summaryRounds: ctx.rounds,
    argumentEdges: [],
    returnEdges: [],
    captureEdges: [],
    effects: [],
    summaries: [],
    limitations: [
      "static call targets do not prove runtime dispatch",
      "summaries are may-analyses; no purity is claimed",
    ],
  };
  let captureWriteCount = 0;
  const budget = () => {
    if (
      out.argumentEdges.length +
        out.returnEdges.length +
        out.captureEdges.length +
        captureWriteCount >=
      limits.maxInterproceduralEdges
    ) {
      ctx.skip("interprocedural-edge-limit");
      out.truncated = true;
      return false;
    }
    return true;
  };
  const inScope = new Set(built.map((b) => b.id));
  const emittedDefs = new Set(
    built.flatMap((b) =>
      b.cfg.defs.filter((d) => isActive(d, b.defsById)).map((d) => d.id),
    ),
  );

  // call graph SCCs (Tarjan), deterministic by function order
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const sccOf = new Map();
  let counter = 0;
  let sccCount = 0;
  const succ = (b) => {
    const ids = new Set();
    for (const rec of b.cfg.calls) {
      spend();
      if (rec.callee && inScope.has(rec.callee.id)) ids.add(rec.callee.id);
    }
    return [...ids].sort();
  };
  const byId = new Map(built.map((b) => [b.id, b]));
  const strong = (b) => {
    index.set(b.id, counter);
    low.set(b.id, counter++);
    stack.push(b.id);
    onStack.add(b.id);
    for (const w of succ(b)) {
      if (!index.has(w)) {
        strong(byId.get(w));
        low.set(b.id, Math.min(low.get(b.id), low.get(w)));
      } else if (onStack.has(w))
        low.set(b.id, Math.min(low.get(b.id), index.get(w)));
    }
    if (low.get(b.id) === index.get(b.id)) {
      const members = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        members.push(w);
      } while (w !== b.id);
      for (const m of members)
        sccOf.set(m, { id: sccCount, size: members.length });
      sccCount++;
    }
  };
  for (const b of built) if (!index.has(b.id)) strong(b);

  for (const b of built) {
    const st = state.get(b.id);
    const sc = sccOf.get(b.id);
    const selfCall = b.cfg.calls.some((r) => r.callee === b);
    out.summaries.push({
      function: b.id,
      scc: sc.id,
      recursive: sc.size > 1 || selfCall,
      parametersReachingReturn: [...st.toReturn].sort((x, y) => x - y),
      parametersMutated: [...st.mutated].sort((x, y) => x - y),
      parametersEscaping: [...st.escapes].sort((x, y) => x - y),
    });
  }

  for (const b of built) {
    // index uses by the call-argument slots that enclose them, and defs /
    // returns by the calls whose result they receive
    const bySlot = new Map();
    for (const u of b.cfg.uses)
      u.argChain.forEach((slot, at) => {
        spend();
        if (!bySlot.has(slot)) bySlot.set(slot, []);
        bySlot.get(slot).push({ id: u.id, rest: u.argChain.slice(at + 1) });
      });
    const callsBySlot = new Map();
    for (const inner of b.cfg.calls)
      inner.chain.forEach((slot, at) => {
        spend();
        if (!callsBySlot.has(slot)) callsBySlot.set(slot, []);
        callsBySlot
          .get(slot)
          .push({ id: inner.key, rest: inner.chain.slice(at + 1) });
      });
    const defsByCall = new Map();
    for (const d of b.cfg.defs)
      if (isActive(d, b.defsById))
        for (const c of d.calls ?? []) {
          spend();
          if (!defsByCall.has(c.call)) defsByCall.set(c.call, []);
          defsByCall.get(c.call).push({ id: d.id, chain: c.chain });
        }
    const returnsByCall = new Map();
    for (const r of b.cfg.returns)
      for (const c of r.calls) {
        spend();
        if (!returnsByCall.has(c.call)) returnsByCall.set(c.call, []);
        returnsByCall.get(c.call).push({ node: r.node, chain: c.chain });
      }
    for (const rec of b.cfg.calls) {
      spend();
      if (!rec.callee) {
        const escapes = rec.args
          .filter((a) => a.objectLike)
          .map((a) => a.rootSymbol)
          .sort();
        out.effects.push({
          kind: "unknown-call-effects",
          call: rec.key,
          function: b.id,
          escapingArguments: escapes,
          ...(rec.receiver ? { receiver: rec.receiver } : {}),
          assumption:
            "object-like arguments may be mutated or retained; result unknown",
        });
        continue;
      }
      const callee = rec.callee;
      if (!inScope.has(callee.id)) continue;
      for (const write of rec.captureWrites ?? []) {
        spend();
        if (!emittedDefs.has(write.from) || !emittedDefs.has(write.to))
          continue;
        if (!budget()) break;
        out.effects.push({
          kind: "capture-write",
          call: rec.key,
          function: b.id,
          from: write.from,
          to: write.to,
        });
        captureWriteCount++;
      }
      for (const arg of rec.args) {
        if (!budget()) break;
        const from = (bySlot.get(`${rec.key}#${arg.index}`) ?? [])
          .filter((x) => callPasses(x.rest))
          .map((x) => x.id);
        const fromCalls = (callsBySlot.get(`${rec.key}#${arg.index}`) ?? [])
          .filter((x) => callPasses(x.rest))
          .map((x) => x.id);
        const targets = argumentTargets(rec, callee, arg.index);
        for (const p of targets) {
          if (!budget()) break;
          spend(from.length + fromCalls.length + p.defIds.length);
          out.argumentEdges.push({
            kind: "argument-to-parameter",
            call: rec.key,
            caller: b.id,
            callee: callee.id,
            argumentIndex: arg.index,
            parameterIndex: p.index,
            spread: arg.spread || undefined,
            from,
            fromCalls,
            argumentLocation: arg.location,
            to: p.defIds,
          });
        }
      }
      // return-to-caller
      const fromUses = [];
      for (const r of callee.cfg.returns)
        if (callee.solved.reachable?.has(r.node))
          fromUses.push(...ctx.valueSources(r));
      const toDefs = (defsByCall.get(rec.key) ?? [])
        .filter((x) => callPasses(x.chain))
        .map((x) => x.id);
      const toReturns = (returnsByCall.get(rec.key) ?? [])
        .filter((x) => callPasses(x.chain))
        .map((x) => x.node);
      if ((toDefs.length || toReturns.length) && budget()) {
        spend(
          fromUses.length +
            toDefs.length +
            toReturns.length +
            callee.cfg.returns.length,
        );
        out.returnEdges.push({
          kind: "return-to-caller",
          call: rec.key,
          caller: b.id,
          callee: callee.id,
          from: [...new Set(fromUses)],
          capturedInputs: (rec.captureReads ?? [])
            .filter((u) => state.get(callee.id).freeReturns.has(u.symbolId))
            .map((u) => u.id),
          fromReturns: callee.cfg.returns
            .filter((r) => callee.solved.reachable?.has(r.node))
            .map((r) => r.node),
          returnArgumentIndices: rec.args
            .filter((arg) =>
              argumentTargets(rec, callee, arg.index).some((p) =>
                state.get(callee.id).toReturn.has(p.index),
              ),
            )
            .map((arg) => arg.index),
          toDefinitions: toDefs,
          toReturns,
        });
      }
    }
  }

  // Closure/module relationships are flow-insensitive may edges. Include
  // captured object bases and property writes, with wildcard matches.
  const defsBySymbol = new Map();
  for (const b of built) {
    for (const d of b.cfg.defs) {
      if (!isActive(d, b.defsById) || d.kind === "capture-effect") continue;
      const key = d.baseSymbolId ?? d.symbolId;
      if (!defsBySymbol.has(key)) defsBySymbol.set(key, []);
      defsBySymbol.get(key).push({ def: d, fn: b.id });
    }
  }
  for (const b of built) {
    for (const u of b.cfg.uses) {
      if (u.kind !== "read" && u.kind !== "property-read") continue;
      for (const { def: d, fn } of defsBySymbol.get(
        u.baseSymbolId ?? u.symbolId,
      ) ?? []) {
        spend();
        if (fn === b.id) continue;
        if (d.baseSymbolId !== undefined) {
          if (u.baseOfAccess) continue;
          if (
            u.kind === "property-read" &&
            !pathOverlaps(d.propertyPath ?? [null], u.propertyPath ?? [null])
          )
            continue;
        } else if (u.kind === "property-read") continue;
        if (!budget()) break;
        out.captureEdges.push({
          kind: u.importedFrom ? "import" : "capture",
          from: d.id,
          to: u.id,
          fromFunction: fn,
          toFunction: b.id,
          flowInsensitive: true,
          ...(d.baseSymbolId !== undefined ? { via: "heap" } : {}),
        });
      }
    }
  }
  return out;
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
