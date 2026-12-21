import path from "node:path";
import ts from "typescript";

// Data-flow foundation contributed by DeepSeek, adapted to Cleanser's ESM
// compiler host. These are intraprocedural may-reaching definitions, not
// interprocedural taint, purity or alias proofs.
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
  const paramDefs = [];
  const tryRanges = [];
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

  function addPathUse(cfgNode, rootSym, propertyName, ident) {
    spend();
    if (uses.length >= limits.maxDefinitionsPerFunction)
      throw new LimitError("definitions", fnId);
    const sid = stableSymbolId(rootSym, root);
    if (!sid) return;
    const u = {
      id: `${fnId}:u${useSeq++}`,
      symbolId: `${sid}.${propertyName}`,
      kind: "property-read",
      baseSymbolId: sid,
      propertyName,
      external: false,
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
      const d = {
        id: `${fnId}:d${defSeq++}`,
        symbolId: sid,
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
        addDef(el.name, cfgNode, "destructure", elSrc);
      }
    } else if (
      ts.isPropertyAccessExpression(target) ||
      ts.isElementAccessExpression(target)
    ) {
      const rootId = rootIdentifier(target.expression);
      const objSym = rootId && checker.getSymbolAtLocation(rootId);
      const sid =
        objSym && isValueSymbol(objSym) && stableSymbolId(objSym, root);
      if (sid) {
        const direct = rootIdentifier(target.expression) === target.expression;
        let propName = "*";
        if (direct && ts.isPropertyAccessExpression(target))
          propName = target.name.getText();
        else if (
          direct &&
          ts.isElementAccessExpression(target) &&
          (ts.isStringLiteralLike(target.argumentExpression) ||
            ts.isNumericLiteral(target.argumentExpression))
        )
          propName = target.argumentExpression.text;
        const d = {
          id: `${fnId}:d${defSeq++}`,
          symbolId: `${sid}.${propName}`,
          kind: "property-write",
          // wildcard/deep writes cannot kill a specific path
          conditional: condDepth > 0 || propName === "*",
          baseSymbolId: sid,
          propertyName: propName,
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

  function addAlias(target, rhs0, cfgNode) {
    let rhs = rhs0;
    if (aliases.length >= limits.maxAliases)
      throw new LimitError("aliases", fnId);
    if (!ts.isIdentifier(target)) return;
    let source = rhs;
    let kind = "identifier";
    while (
      ts.isParenthesizedExpression(source) ||
      ts.isAsExpression(source) ||
      ts.isNonNullExpression(source)
    )
      source = source.expression;
    if (
      (ts.isPropertyAccessExpression(source) ||
        ts.isElementAccessExpression(source)) &&
      isObjectLike(target)
    ) {
      // a reference into a field may mutate the root object: coarse alias
      const r = rootIdentifier(source);
      if (!r) return;
      source = r;
      kind = "field";
    }
    if (!ts.isIdentifier(source)) return;
    rhs = source;
    const ts1 = checker.getSymbolAtLocation(target);
    const ts2 = checker.getSymbolAtLocation(rhs);
    if (!ts1 || !ts2) return;
    const s1 = stableSymbolId(ts1, root);
    const s2 = stableSymbolId(ts2, root);
    if (!s1 || !s2 || s1 === s2) return;
    aliases.push({
      id: `${fnId}:a${aliasSeq++}`,
      kind,
      target: s1,
      source: s2,
      location: locOf(target, target.getSourceFile(), root),
      nodeId: cfgNode.id,
    });
  }

  function targetReads(node, cfgNode) {
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      if (ts.isIdentifier(node.expression))
        addUse(node.expression, cfgNode, "read", undefined, {
          baseOfAccess: true,
        });
      else walkExpr(node.expression, cfgNode);
      if (ts.isElementAccessExpression(node))
        walkExpr(node.argumentExpression, cfgNode);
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
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      if (node.flags & ts.NodeFlags.OptionalChain && hasWrite(node)) {
        conditionally(() => targetReads(node, cfgNode));
        return;
      }
      targetReads(node, cfgNode);
      const rootId = rootIdentifier(node.expression);
      const rootSym = rootId && checker.getSymbolAtLocation(rootId);
      if (rootSym && isValueSymbol(rootSym)) {
        const direct = rootId === node.expression;
        let prop = "*";
        if (direct && ts.isPropertyAccessExpression(node))
          prop = node.name.getText();
        else if (
          direct &&
          ts.isElementAccessExpression(node) &&
          (ts.isStringLiteralLike(node.argumentExpression) ||
            ts.isNumericLiteral(node.argumentExpression))
        )
          prop = node.argumentExpression.text;
        addPathUse(cfgNode, rootSym, prop, node.name ?? node);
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
    const sf = node.getSourceFile();
    const key = "call:" + relPath(sf.fileName, root) + ":" + node.getStart(sf);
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
      const sym = rootId && checker.getSymbolAtLocation(rootId);
      const sid = sym && isValueSymbol(sym) ? stableSymbolId(sym, root) : null;
      rec.args.push({ index: i, spread, rootSymbol: sid });
      if (sid && isObjectLike(arg)) effectDefs.push({ i, sid, arg });
    }
    // Possible callee mutation of object-like arguments (activated by the
    // solver loop: always for unknown calls, by summary for resolved ones).
    for (const { i, sid, arg } of effectDefs) {
      if (defs.length >= limits.maxDefinitionsPerFunction)
        throw new LimitError("definitions", fnId);
      const d = {
        id: `${fnId}:d${defSeq++}`,
        symbolId: `${sid}.*`,
        kind: "call-effect",
        conditional: true,
        baseSymbolId: sid,
        propertyName: "*",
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
        returns.push({ node: n.id, ...collect(n, mRet) });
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
        if (ts.isCaseClause(clause)) walkExpr(clause.expression, disc);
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
      const firstDef = defs.length;
      if (p.initializer) {
        conditionally(() => walkExpr(p.initializer, entry));
      }
      addDef(p.name, entry, "parameter");
      paramDefs.push({
        index: pIndex,
        rest: Boolean(p.dotDotDotToken),
        defIds: defs.slice(firstDef).map((d) => d.id),
        symbolIds: defs.slice(firstDef).map((d) => d.symbolId),
      });
    }
  }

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
      returns.push({ node: ret.id, ...collect(ret, mRet) });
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
  for (const a of aliases) parent.set(find(a.target), find(a.source));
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
        if (m === d.baseSymbolId) continue;
        if (defs.length >= limits.maxDefinitionsPerFunction)
          throw new LimitError("definitions", fnId);
        const copy = {
          ...d,
          id: `${fnId}:d${defSeq++}`,
          symbolId: `${m}.${d.propertyName}`,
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
      else {
        const use = usesById.get(event.use);
        for (const id of state) {
          spend();
          const d = defsById.get(id);
          let via = null;
          if (d.symbolId === use.symbolId) via = "reaching";
          else if (d.baseSymbolId !== undefined) {
            if (
              use.kind === "property-read" &&
              use.baseSymbolId === d.baseSymbolId &&
              (d.propertyName === "*" || use.propertyName === "*")
            )
              via = "heap";
            else if (
              use.kind === "read" &&
              !use.baseOfAccess &&
              use.symbolId === d.baseSymbolId
            )
              via = "heap";
          }
          if (!via) continue;
          if (flow.length >= limits.maxEdges) throw new LimitError("edges");
          flow.push({ def: id, use: use.id, via });
        }
      }
    }
  }
  return { converged: true, iterations, flow };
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
    result.limitations.push(message);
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
  const resolveTarget = (node, has) => {
    const type = checker.getTypeAtLocation(node.expression);
    const dynamic =
      type.isUnion() ||
      Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
    if (dynamic) return undefined;
    let target = checker.getResolvedSignature(node)?.declaration;
    if (!target || !has(target)) {
      let symbol = checker.getSymbolAtLocation(node.expression);
      if (symbol?.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      target = symbol?.declarations?.find(
        (d) =>
          has(d) ||
          (ts.isVariableDeclaration(d) && d.initializer && has(d.initializer)),
      );
      if (target && ts.isVariableDeclaration(target))
        target = target.initializer;
    }
    return target && has(target) ? target : undefined;
  };
  const isNew = (rec) => ts.isNewExpression(rec.node);
  let interFailed = null;
  try {
    for (const b of built) {
      for (const rec of b.cfg.calls) {
        spend();
        const target = resolveTarget(rec.node, (d) => builtByNode.has(d));
        rec.caller = b;
        rec.callee = target ? builtByNode.get(target) : null;
        callByKey.set(rec.key, rec);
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
      { toReturn: new Set(), mutated: new Set(), escapes: new Set() },
    ]),
  );
  const paramFor = (callee, index) => {
    const params = callee.cfg.paramDefs;
    const exact = params.find((p) => p.index === index && !p.rest);
    if (exact) return exact;
    return params.find((p) => p.rest && p.index <= index) ?? null;
  };
  const argMaps = (rec, callee, set) => {
    // does argument i of this call reach a parameter listed in `set`?
    return (i) => {
      if (rec.spread) {
        // unknown positions at/after the first spread: assume any parameter
        const firstSpread = rec.args.findIndex((a) => a.spread);
        if (i >= firstSpread) return set.size > 0;
      }
      const p = paramFor(callee, i);
      return Boolean(p && set.has(p.index));
    };
  };
  const callPasses = (chain) => {
    for (let k = chain.length - 1; k >= 0; k--) {
      const hash = chain[k].lastIndexOf("#");
      const rec = callByKey.get(chain[k].slice(0, hash));
      const idx = Number(chain[k].slice(hash + 1));
      if (!rec || !rec.callee || isNew(rec)) continue; // unknown: may flow
      if (!argMaps(rec, rec.callee, state.get(rec.callee.id).toReturn)(idx))
        return false;
    }
    return true;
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
          const on = !rec.callee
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
      if (!isActive(d, defsById)) continue;
      const effect = effectOf(d, defsById);
      if (effect) {
        const rec = callByKey.get(effect.call);
        for (const u of rec.argUses) link(u, d.id);
      }
      for (const src of d.sources ?? [])
        if (callPasses(src.chain)) link(src.use, d.id);
    }
    const defToUses = new Map();
    for (const f of b.solved.flow) {
      if (!defToUses.has(f.def)) defToUses.set(f.def, []);
      defToUses.get(f.def).push(f.use);
    }
    const returnUses = new Set();
    for (const r of cfg.returns)
      for (const src of r.sources)
        if (callPasses(src.chain)) returnUses.add(src.use);
    const localDeclared = new Set(
      cfg.defs
        .filter((d) => d.kind === "declaration" || d.kind === "parameter")
        .map((d) => d.symbolId),
    );
    const sum = { toReturn: new Set(), mutated: new Set(), escapes: new Set() };
    const classes = cfg.aliasClasses;
    const classOf = (sym) => classes.find((c) => c.includes(sym)) ?? [sym];
    for (const p of cfg.paramDefs) {
      const symbols = new Set(p.symbolIds.flatMap((x) => classOf(x)));
      // mutation: any active heap write based on the parameter or an alias,
      // here or in another function (closure) writing the same symbol
      for (const sym of symbols)
        if (writers.get(sym)?.has(b.id)) sum.mutated.add(p.index);
      for (const sym of p.symbolIds)
        for (const fnId2 of writers.get(sym) ?? [])
          if (fnId2 !== b.id) sum.mutated.add(p.index);
      if (p.symbolIds.some((x) => captured.has(x))) {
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
        if (
          d.baseSymbolId !== undefined &&
          !localDeclared.has(d.baseSymbolId) &&
          d.id !== undefined &&
          !p.defIds.includes(d.id)
        )
          sum.escapes.add(p.index);
        for (const u of defToUses.get(dId) ?? []) {
          if (seenU.has(u)) continue;
          seenU.add(u);
          if (returnUses.has(u)) sum.toReturn.add(p.index);
          for (const d2 of useToDefs.get(u) ?? []) {
            if (seenD.has(d2)) continue;
            seenD.add(d2);
            queue.push(d2);
          }
        }
      }
      // passing to an unknown callee or to a callee that lets it escape
      for (const rec of cfg.calls) {
        for (const a of rec.args) {
          if (!p.symbolIds.includes(a.rootSymbol)) continue;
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
  const sameSet = (x, y) => x.size === y.size && [...x].every((v) => y.has(v));
  let rounds = 0;
  let stable = false;
  if (!interFailed) activateEffects();
  try {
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
        for (const key of ["toReturn", "mutated", "escapes"]) {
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
      void sameSet;
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    interFailed = error.kind;
  }
  if (interFailed) skip("interprocedural-skipped: " + interFailed);
  if (!stable && !interFailed) {
    skip("interprocedural-summaries-did-not-converge");
    for (const b of built) {
      for (const d of b.cfg.defs) if (d.kind === "call-effect") d.active = true;
      b.dirty = true;
      const st = state.get(b.id);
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
    if (!solved.converged) skip("did-not-converge: " + id);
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
  result.interprocedural = interFailed
    ? {
        version: 1,
        failed: interFailed,
        argumentEdges: [],
        returnEdges: [],
        captureEdges: [],
        effects: [],
        summaries: [],
        limitations: [
          "interprocedural analysis skipped: " + interFailed,
          "call effects and cross-function flow are not reflected",
        ],
      }
    : buildInterprocedural({
        built: built.filter((b) => summaries.has(b.fn)),
        callByKey,
        state,
        callPasses,
        argMaps,
        paramFor,
        limits,
        skip,
        isNew,
        result,
        rounds,
        stable,
      });
  result.stats.interproceduralEdges =
    result.interprocedural.argumentEdges.length +
    result.interprocedural.returnEdges.length +
    result.interprocedural.captureEdges.length;

  // Static call targets only. This is NOT argument or return propagation.
  try {
    for (const sf of sourceFiles) {
      if (program.getSyntacticDiagnostics(sf).length) continue;
      const visit = (node, depth = 0) => {
        spend();
        if (depth > 256) throw new LimitError("syntax-depth");
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          if (result.calls.length >= limits.maxCalls)
            throw new LimitError("calls");
          const target = resolveTarget(node, (d) => summaries.has(d));
          const summary = summaries.get(target);
          const call = {
            id: "call:" + relPath(sf.fileName, root) + ":" + node.getStart(sf),
            location: locOf(node, sf, root),
            argumentCount: node.arguments?.length ?? 0,
            resolved: Boolean(summary),
            targetFunction: summary?.id ?? null,
            kind: "call",
          };
          result.calls.push(call);
          if (!summary)
            result.unresolved.push({
              kind: "unknown-call",
              call: call.id,
              location: call.location,
              reason: "no-included-static-implementation",
            });
        }
        ts.forEachChild(node, (child) => visit(child, depth + 1));
      };
      visit(sf);
    }
  } catch (error) {
    if (!(error instanceof LimitError)) throw error;
    skip("call-analysis-skipped: " + error.kind);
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
  const { built, callByKey, state, callPasses, argMaps, paramFor, limits } =
    ctx;
  const out = {
    version: 1,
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
  const budget = () => {
    if (
      out.argumentEdges.length +
        out.returnEdges.length +
        out.captureEdges.length >=
      limits.maxInterproceduralEdges
    ) {
      ctx.skip("interprocedural-edge-limit");
      return false;
    }
    return true;
  };
  const inScope = new Set(built.map((b) => b.id));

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
    for (const rec of b.cfg.calls)
      if (rec.callee && inScope.has(rec.callee.id)) ids.add(rec.callee.id);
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
        if (!bySlot.has(slot)) bySlot.set(slot, []);
        bySlot.get(slot).push({ id: u.id, rest: u.argChain.slice(at + 1) });
      });
    const defsByCall = new Map();
    for (const d of b.cfg.defs)
      for (const c of d.calls ?? []) {
        if (!defsByCall.has(c.call)) defsByCall.set(c.call, []);
        defsByCall.get(c.call).push({ id: d.id, chain: c.chain });
      }
    const returnsByCall = new Map();
    for (const r of b.cfg.returns)
      for (const c of r.calls) {
        if (!returnsByCall.has(c.call)) returnsByCall.set(c.call, []);
        returnsByCall.get(c.call).push({ node: r.node, chain: c.chain });
      }
    for (const rec of b.cfg.calls) {
      if (!rec.callee) {
        const escapes = rec.args
          .filter((a) => a.rootSymbol)
          .map((a) => a.rootSymbol)
          .sort();
        out.effects.push({
          kind: "unknown-call-effects",
          call: rec.key,
          function: b.id,
          escapingArguments: escapes,
          assumption:
            "object-like arguments may be mutated or retained; result unknown",
        });
        continue;
      }
      const callee = rec.callee;
      if (!inScope.has(callee.id)) continue;
      for (const arg of rec.args) {
        if (!budget()) break;
        const from = (bySlot.get(`${rec.key}#${arg.index}`) ?? [])
          .filter((x) => callPasses(x.rest))
          .map((x) => x.id);
        if (!from.length) continue;
        const targets = arg.spread
          ? callee.cfg.paramDefs.filter((p) => p.index >= arg.index || p.rest)
          : [paramFor(callee, arg.index)].filter(Boolean);
        for (const p of targets) {
          out.argumentEdges.push({
            kind: "argument-to-parameter",
            call: rec.key,
            caller: b.id,
            callee: callee.id,
            argumentIndex: arg.index,
            parameterIndex: p.index,
            spread: arg.spread || undefined,
            from,
            to: p.defIds,
          });
        }
      }
      // return-to-caller
      const fromUses = [];
      for (const r of callee.cfg.returns)
        for (const src of r.sources)
          if (callPasses(src.chain)) fromUses.push(src.use);
      const toDefs = (defsByCall.get(rec.key) ?? [])
        .filter((x) => callPasses(x.chain))
        .map((x) => x.id);
      const toReturns = (returnsByCall.get(rec.key) ?? [])
        .filter((x) => callPasses(x.chain))
        .map((x) => x.node);
      if ((toDefs.length || toReturns.length) && budget())
        out.returnEdges.push({
          kind: "return-to-caller",
          call: rec.key,
          caller: b.id,
          callee: callee.id,
          from: [...new Set(fromUses)],
          toDefinitions: toDefs,
          toReturns,
        });
    }
  }

  // closure / module capture and cross-function writes: flow-insensitive
  const defsBySymbol = new Map();
  for (const b of built) {
    const byDef = new Map(b.cfg.defs.map((d) => [d.id, d]));
    for (const d of b.cfg.defs) {
      if (d.baseSymbolId !== undefined || !isActive(d, byDef)) continue;
      if (!defsBySymbol.has(d.symbolId)) defsBySymbol.set(d.symbolId, []);
      defsBySymbol.get(d.symbolId).push({ id: d.id, fn: b.id });
    }
  }
  for (const b of built) {
    for (const u of b.cfg.uses) {
      if (u.kind !== "read" || u.baseOfAccess) continue;
      for (const d of defsBySymbol.get(u.symbolId) ?? []) {
        if (d.fn === b.id) continue;
        if (!budget()) break;
        out.captureEdges.push({
          kind: u.importedFrom ? "import" : "capture",
          from: d.id,
          to: u.id,
          fromFunction: d.fn,
          toFunction: b.id,
          flowInsensitive: true,
        });
      }
    }
  }
  void ctx.result;
  return out;
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
