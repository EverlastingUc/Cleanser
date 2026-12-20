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
  maxWork: 2000000,
  maxStateEntries: 250000,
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

  function addUse(ident, cfgNode, kind, explicitSymbol) {
    spend();
    if (uses.length >= limits.maxDefinitionsPerFunction) {
      throw new LimitError("definitions", fnId);
    }
    const sym = explicitSymbol ?? checker.getSymbolAtLocation(ident);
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
      location: locOf(ident, ident.getSourceFile(), root),
      nodeId: cfgNode.id,
    };
    uses.push(u);
    cfgNode.uses.push(u.id);
    cfgNode.events.push({ use: u.id });
  }

  function addDef(target, cfgNode, kind) {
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
        if (el.initializer) {
          if (hasWrite(el.initializer)) unsupported("binding-default-write");
          walkExpr(el.initializer, cfgNode);
        }
        addDef(el.name, cfgNode, "destructure");
      }
    } else if (
      ts.isPropertyAccessExpression(target) ||
      ts.isElementAccessExpression(target)
    ) {
      const objSym = checker.getSymbolAtLocation(target.expression);
      if (objSym) {
        const sid = stableSymbolId(objSym, root);
        if (sid) {
          const propName = ts.isPropertyAccessExpression(target)
            ? target.name.getText()
            : "*";
          const d = {
            id: `${fnId}:d${defSeq++}`,
            symbolId: `${sid}.${propName}`,
            kind: "property-write",
            baseSymbolId: sid,
            propertyName: propName,
            location: locOf(
              target.name || target,
              target.getSourceFile(),
              root,
            ),
            nodeId: cfgNode.id,
          };
          defs.push(d);
          cfgNode.defs.push(d.id);
          cfgNode.events.push({ def: d.id });
        }
      }
    }
  }

  function addAlias(target, rhs, cfgNode) {
    if (aliases.length >= limits.maxAliases)
      throw new LimitError("aliases", fnId);
    if (!ts.isIdentifier(target) || !ts.isIdentifier(rhs)) return;
    const ts1 = checker.getSymbolAtLocation(target);
    const ts2 = checker.getSymbolAtLocation(rhs);
    if (!ts1 || !ts2) return;
    const s1 = stableSymbolId(ts1, root);
    const s2 = stableSymbolId(ts2, root);
    if (!s1 || !s2 || s1 === s2) return;
    aliases.push({
      id: `${fnId}:a${aliasSeq++}`,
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
      walkExpr(node.expression, cfgNode);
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
      if (node.flags & ts.NodeFlags.OptionalChain && hasWrite(node))
        unsupported("optional-chain-write");
      targetReads(node, cfgNode);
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
        if (
          [
            ts.SyntaxKind.AmpersandAmpersandEqualsToken,
            ts.SyntaxKind.BarBarEqualsToken,
            ts.SyntaxKind.QuestionQuestionEqualsToken,
          ].includes(op)
        )
          unsupported("conditional-assignment");
        if (op === ts.SyntaxKind.EqualsToken) targetReads(node.left, cfgNode);
        else walkExpr(node.left, cfgNode);
        walkExpr(node.right, cfgNode);
        addDef(node.left, cfgNode, "assignment");
        if (op === ts.SyntaxKind.EqualsToken)
          addAlias(node.left, node.right, cfgNode);
        return;
      }
      if (
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(op) &&
        hasWrite(node.right)
      )
        unsupported("short-circuit-write");
      walkExpr(node.left, cfgNode);
      walkExpr(node.right, cfgNode);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      if (hasWrite(node.whenTrue) || hasWrite(node.whenFalse))
        unsupported("conditional-write");
      walkExpr(node.condition, cfgNode);
      walkExpr(node.whenTrue, cfgNode);
      walkExpr(node.whenFalse, cfgNode);
      return;
    }
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
      walkExpr(node.operand, cfgNode);
      if (
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
          node.operator,
        )
      ) {
        addDef(node.operand, cfgNode, "assignment");
      }
      return;
    }
    if (
      (ts.isCallExpression(node) || ts.isElementAccessExpression(node)) &&
      node.flags & ts.NodeFlags.OptionalChain &&
      hasWrite(node)
    )
      unsupported("optional-chain-write");
    ts.forEachChild(node, (c) => walkExpr(c, cfgNode));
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
    if (
      ts.isLabeledStatement(stmt) ||
      ts.isSwitchStatement(stmt) ||
      ts.isTryStatement(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isWithStatement(stmt)
    )
      unsupported(ts.SyntaxKind[stmt.kind]);
    if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
      if (stmt.label || !loopTargets.length) unsupported("labeled-transfer");
      edge(
        incoming,
        ts.isBreakStatement(stmt)
          ? loopTargets.at(-1).break
          : loopTargets.at(-1).continue,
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
        if (decl.initializer) walkExpr(decl.initializer, n);
        addDef(decl.name, n, "declaration");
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
      loopTargets.push({ break: after, continue: header });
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
            if (decl.initializer) walkExpr(decl.initializer, init);
            addDef(decl.name, init, "declaration");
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
      loopTargets.push({ break: after, continue: increment });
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
      walkExpr(stmt.expression, iterable);
      const header = mkNode("loop-header", here);
      edge(iterable, header);
      const body = mkNode("block", here);
      const after = mkNode("merge", here);
      edge(header, body);
      edge(header, after);
      if (ts.isVariableDeclarationList(stmt.initializer)) {
        for (const decl of stmt.initializer.declarations)
          addDef(decl.name, body, "loop-binding");
      } else {
        targetReads(stmt.initializer, body);
        addDef(stmt.initializer, body, "loop-binding");
      }
      loopTargets.push({ break: after, continue: header });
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
      if (stmt.expression) walkExpr(stmt.expression, n);
      n.terminator = true;
      edge(n, exitNode);
      return { next: null, terminated: true };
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
    for (const p of fnNode.parameters) {
      if (p.initializer) {
        if (hasWrite(p.initializer)) unsupported("parameter-default-write");
        walkExpr(p.initializer, entry);
      }
      addDef(p.name, entry, "parameter");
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
      walkExpr(bodyNode, ret);
      ret.terminator = true;
      edge(ret, exit);
    }
  } else {
    edge(entry, exit);
  }

  return { entry: entry.id, exit: exit.id, nodes, defs, uses, aliases };
}

/* ------------------------------------------------------------------ */
/* Reaching definitions solver                                         */
/* ------------------------------------------------------------------ */

function solveReachingDefs(cfg, limits, spend) {
  const byId = new Map(cfg.nodes.map((n) => [n.id, n]));
  const defsById = new Map(cfg.defs.map((d) => [d.id, d]));
  // Exclude disconnected nodes even when they have their own GEN set.
  const reachable = new Set([cfg.entry]);
  for (const id of reachable) {
    spend();
    for (const next of byId.get(id).successors) reachable.add(next);
  }
  const transfer = (state, def) => {
    const symbol = defsById.get(def).symbolId;
    for (const id of state) {
      spend();
      if (defsById.get(id).symbolId === symbol) state.delete(id);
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
          if (defsById.get(id).symbolId !== use.symbolId) continue;
          if (flow.length >= limits.maxEdges) throw new LimitError("edges");
          flow.push({ def: id, use: use.id, via: "reaching" });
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
      const solved = solveReachingDefs(cfg, limits, spend);
      if (!solved.converged) skip("did-not-converge: " + id);
      if (
        result.nodes.length + cfg.nodes.length > limits.maxTotalNodes ||
        result.definitions.length + cfg.defs.length >
          limits.maxTotalDefinitions ||
        result.references.length + cfg.uses.length >
          limits.maxTotalReferences ||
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
        definitionCount: cfg.defs.length,
        referenceCount: cfg.uses.length,
        converged: solved.converged,
        iterations: solved.iterations,
      };
      result.functions.push(summary);
      for (const node of cfg.nodes)
        result.nodes.push({
          id: node.id,
          function: id,
          kind: node.kind,
          location: node.location,
          successors: node.successors,
        });
      summaries.set(fn, summary);
      result.stats.iterationsMax = Math.max(
        result.stats.iterationsMax,
        solved.iterations,
      );
      for (const d of cfg.defs) result.definitions.push({ ...d, function: id });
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
    } catch (error) {
      if (!(error instanceof LimitError)) throw error;
      skip("function-skipped: " + id + " (" + error.kind + ")");
      if (error.kind === "work") break;
    }
  }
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
          const type = checker.getTypeAtLocation(node.expression);
          const dynamic =
            type.isUnion() ||
            Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
          let target = !dynamic
            ? checker.getResolvedSignature(node)?.declaration
            : undefined;
          if (!dynamic && (!target || !summaries.has(target))) {
            let symbol = checker.getSymbolAtLocation(node.expression);
            if (symbol?.flags & ts.SymbolFlags.Alias)
              symbol = checker.getAliasedSymbol(symbol);
            target = symbol?.declarations?.find(
              (d) =>
                summaries.has(d) ||
                (ts.isVariableDeclaration(d) &&
                  d.initializer &&
                  summaries.has(d.initializer)),
            );
            if (target && ts.isVariableDeclaration(target))
              target = target.initializer;
          }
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

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
