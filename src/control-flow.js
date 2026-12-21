import ts from "typescript";

const LIMITS = Object.freeze({
  maxNodes: 4000,
  maxEdges: 12000,
  maxDepth: 128,
  maxWork: 50000,
});

class GraphLimit extends Error {}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

// This graph models statements within a single function. A transfer target
// remembers the protected region that owns it. Only the intervening finally
// blocks run when control transfers to that target.
export function buildControlFlowGraph(functionNode, sourceFile, options = {}) {
  if (!ts.isFunctionLike(functionNode) || !functionNode.body) return undefined;
  const limits = { ...LIMITS, ...options };
  for (const [key, value] of Object.entries(limits)) {
    const minimum = key === "maxNodes" ? 2 : 1;
    if (
      !Object.hasOwn(LIMITS, key) ||
      !Number.isSafeInteger(value) ||
      value < minimum ||
      value > LIMITS[key]
    )
      throw new RangeError("Invalid control-flow limit: " + key);
  }

  const start = functionNode.getStart(sourceFile);
  const end = functionNode.getEnd();
  const entry = {
    id: "entry",
    kind: "entry",
    label: "entry",
    start,
    end: start,
    reachable: true,
  };
  const exit = {
    id: "exit",
    kind: "exit",
    label: "exit",
    start: end,
    end,
    reachable: false,
  };
  const nodes = [];
  const edges = [];
  const occurrences = new Map();
  const knownEdges = new Set();
  const limitations = new Set();
  let work = 0;
  let depth = 0;
  function spend() {
    if (++work > limits.maxWork) throw new GraphLimit("maxWork");
  }

  function text(node) {
    const offset = node.getStart(sourceFile);
    return sourceFile.text
      .slice(offset, Math.min(node.getEnd(), offset + 160))
      .replace(/\s+/gu, " ")
      .trim();
  }

  function addNode(node, kind, label = text(node), synthetic = false) {
    spend();
    if (nodes.length + 2 >= limits.maxNodes) throw new GraphLimit("maxNodes");
    const start = synthetic ? node.getEnd() : node.getStart(sourceFile);
    const end = node.getEnd();
    const occurrence = occurrences.get(start) ?? 0;
    occurrences.set(start, occurrence + 1);
    const id = "b" + start + (occurrence ? "_" + occurrence : "");
    nodes.push({ id, kind, label, start, end, reachable: false });
    return id;
  }

  function edge(from, to, kind = "next", approximate = false) {
    spend();
    const key = [from, to, kind, approximate].join("\0");
    if (knownEdges.has(key)) return;
    if (edges.length >= limits.maxEdges) throw new GraphLimit("maxEdges");
    knownEdges.add(key);
    edges.push({ from, to, kind, approximate });
  }

  function merge(node, next) {
    const id = addNode(node, "merge", "merge", true);
    edge(id, next);
    return id;
  }

  const target = (id, context) => ({ id, scope: context.scope });
  const leave = { id: exit.id, scope: null };

  // Use a distinct copy for each continuation. A shared cleanup exit with
  // multiple successors would incorrectly let a return resume normal code.
  // A transfer inside cleanup uses the outer context, superseding the pending
  // completion. The cache also bounds duplication for repeated destinations.
  function route(destination, context, reason) {
    spend();
    const scope = context.scope;
    if (scope === destination.scope) return destination.id;
    const key = reason + ":" + destination.id;
    if (scope.entries.has(key)) return scope.entries.get(key);
    const after = route(destination, scope.outer, reason);
    const resume = addNode(scope.block, "resume", "resume " + reason, true);
    edge(resume, after, reason === "normal" ? "next" : reason);
    const body = statement(scope.block, resume, scope.outer);
    const first = addNode(scope.block, "finally", "finally (" + reason + ")");
    edge(first, body);
    scope.entries.set(key, first);
    return first;
  }

  // No expression evaluation is performed. These cases are syntactically
  // safe to evaluate at statement granularity. Other expressions may throw.
  function mayThrow(node) {
    return (
      !!node &&
      !(
        ts.isLiteralExpression(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isRegularExpressionLiteral(node) ||
        node.kind === ts.SyntaxKind.TrueKeyword ||
        node.kind === ts.SyntaxKind.FalseKeyword ||
        node.kind === ts.SyntaxKind.NullKeyword
      )
    );
  }

  function exception(id, context) {
    limitations.add("implicit-exceptions");
    edge(id, route(context.throwTarget, context, "throw"), "exception", true);
  }

  function evaluate(node, context, kind = "statement", label) {
    const id = addNode(node, kind, label);
    if (mayThrow(node)) exception(id, context);
    return id;
  }

  function sequence(statements, next, context) {
    let first = next;
    for (let i = statements.length - 1; i >= 0; i--)
      first = statement(statements[i], first, context);
    return first;
  }

  function withLabels(context, labels, breakId, continueId) {
    if (!labels.length) return context;
    const bindings = new Map(context.labels);
    for (const label of labels) {
      spend();
      bindings.set(label, {
        breakTarget: target(breakId, context),
        continueTarget: continueId ? target(continueId, context) : undefined,
      });
    }
    return { ...context, labels: bindings };
  }

  function loop(node, next, context, labels) {
    const after = merge(node, next);
    let condition, first, advance;
    const classic = ts.isForStatement(node);
    const iterator = ts.isForInStatement(node) || ts.isForOfStatement(node);
    if (iterator) {
      const mode = ts.isForInStatement(node) ? "in" : "of";
      const init = evaluate(node.expression, context, "initializer");
      condition = addNode(
        node,
        "condition",
        text(node.initializer) + " " + mode + " " + text(node.expression),
      );
      exception(condition, context);
      edge(init, condition);
      first = init;
      limitations.add("iterator-protocol");
    } else {
      const expr = classic ? node.condition : node.expression;
      condition = expr
        ? evaluate(expr, context, "condition")
        : addNode(node, "condition", "true");
      first = condition;
      if (classic && node.initializer) {
        first = evaluate(node.initializer, context, "initializer");
        edge(first, condition);
      }
      if (classic && node.incrementor) {
        advance = evaluate(node.incrementor, context, "update");
        edge(advance, condition);
      }
    }
    advance ??= condition;
    const inner = {
      ...withLabels(context, labels, after, advance),
      breakTarget: target(after, context),
      continueTarget: target(advance, context),
    };
    const body = statement(node.statement, advance, inner);
    edge(condition, body, "true");
    if (!classic || node.condition) edge(condition, after, "false");
    return ts.isDoStatement(node) ? body : first;
  }

  function switchFlow(node, next, context) {
    const after = merge(node, next);
    const inner = { ...context, breakTarget: target(after, context) };
    const clauses = node.caseBlock.clauses;
    const bodies = [];
    let fallback = after;
    let following = after;
    // Fallthrough visits the next body, never the next case expression.
    for (let i = clauses.length - 1; i >= 0; i--) {
      spend();
      const clause = clauses[i];
      const body = sequence(clause.statements, following, inner);
      const isDefault = ts.isDefaultClause(clause);
      const entry = addNode(
        clause,
        "case",
        isDefault ? "default" : "case " + text(clause.expression),
      );
      edge(entry, body);
      if (isDefault) fallback = entry;
      bodies[i] = following = entry;
    }
    let test = fallback;
    for (let i = clauses.length - 1; i >= 0; i--) {
      const clause = clauses[i];
      if (ts.isDefaultClause(clause)) continue;
      const check = evaluate(clause.expression, context, "case-test");
      edge(check, bodies[i], "match");
      edge(check, test, "no-match");
      test = check;
    }
    const dispatch = evaluate(node.expression, context, "condition");
    edge(dispatch, test);
    return dispatch;
  }

  function tryFlow(node, next, context) {
    const protectedContext = node.finallyBlock
      ? {
          ...context,
          scope: {
            block: node.finallyBlock,
            outer: context,
            entries: new Map(),
          },
        }
      : context;
    const normal = route(target(next, context), protectedContext, "normal");
    let inside = protectedContext;
    if (node.catchClause) {
      const handler = node.catchClause;
      const start = addNode(handler, "catch", "catch");
      if (
        handler.variableDeclaration &&
        !ts.isIdentifier(handler.variableDeclaration.name)
      )
        exception(start, protectedContext);
      edge(start, statement(handler.block, normal, protectedContext));
      // An exception raised by this catch cannot re-enter its own handler.
      inside = {
        ...protectedContext,
        throwTarget: target(start, protectedContext),
      };
    }
    const first = addNode(node, "branch", "try");
    edge(first, statement(node.tryBlock, normal, inside), "normal");
    return first;
  }

  function statement(node, next, context) {
    spend();
    if (++depth > limits.maxDepth) throw new GraphLimit("maxDepth");
    try {
      return build(node, next, context);
    } finally {
      depth--;
    }
  }

  function build(node, next, context) {
    const labels = [];
    while (ts.isLabeledStatement(node)) {
      spend();
      labels.push(node.label.text);
      node = node.statement;
    }
    if (ts.isIterationStatement(node, false))
      return loop(node, next, context, labels);
    context = withLabels(context, labels, next);
    if (ts.isBlock(node)) return sequence(node.statements, next, context);
    if (ts.isIfStatement(node)) {
      const after = merge(node, next);
      const condition = evaluate(node.expression, context, "condition");
      edge(condition, statement(node.thenStatement, after, context), "true");
      edge(
        condition,
        node.elseStatement
          ? statement(node.elseStatement, after, context)
          : after,
        "false",
      );
      return condition;
    }
    if (ts.isSwitchStatement(node)) return switchFlow(node, next, context);
    if (ts.isTryStatement(node)) return tryFlow(node, next, context);
    if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) {
      const throwing = ts.isThrowStatement(node);
      const kind = throwing ? "throw" : "return";
      const terminal = addNode(node, kind);
      if (!throwing && mayThrow(node.expression)) exception(terminal, context);
      edge(
        terminal,
        route(throwing ? context.throwTarget : leave, context, kind),
        kind,
      );
      return terminal;
    }
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      const kind = ts.isContinueStatement(node) ? "continue" : "break";
      const binding = node.label
        ? context.labels.get(node.label.text)
        : context;
      const destination = binding?.[kind + "Target"];
      const id = addNode(node, kind);
      if (!destination) limitations.add("unresolved-transfer");
      edge(id, route(destination ?? leave, context, kind), kind, !destination);
      return id;
    }
    if (ts.isWithStatement(node)) {
      limitations.add("dynamic-scope");
      const id = evaluate(node.expression, context, "with");
      edge(id, statement(node.statement, next, context));
      return id;
    }
    const id = addNode(node, "statement");
    if (ts.isVariableStatement(node)) {
      if (node.declarationList.flags & ts.NodeFlags.Using)
        limitations.add("resource-disposal");
      for (const decl of node.declarationList.declarations) {
        spend();
        if (mayThrow(decl.initializer) || !ts.isIdentifier(decl.name)) {
          exception(id, context);
          break;
        }
      }
    } else if (ts.isExpressionStatement(node)) {
      if (mayThrow(node.expression)) exception(id, context);
    } else if (
      !ts.isFunctionDeclaration(node) &&
      !ts.isEmptyStatement(node) &&
      !ts.isDebuggerStatement(node) &&
      !ts.isTypeAliasDeclaration(node) &&
      !ts.isInterfaceDeclaration(node)
    ) {
      limitations.add("opaque-statement");
      exception(id, context);
    }
    edge(id, next);
    return id;
  }

  const context = { scope: null, throwTarget: leave, labels: new Map() };
  try {
    const body = functionNode.body;
    if (
      functionNode.asteriskToken ||
      functionNode.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    )
      limitations.add("suspension");
    if (ts.isBlock(body)) edge(entry.id, statement(body, exit.id, context));
    else {
      const expression = evaluate(body, context, "return");
      edge(entry.id, expression);
      edge(expression, exit.id, "return");
    }
  } catch (error) {
    if (!(error instanceof GraphLimit)) throw error;
    // No dangling partial subgraph or apparent proof of unreachability.
    return {
      nodes: [entry, { ...exit, reachable: true }],
      edges: [
        { from: entry.id, to: exit.id, kind: "unknown", approximate: true },
      ],
      approximate: true,
      truncated: true,
      limitations: [error.message],
    };
  }
  const successors = new Map();
  for (const { from, to } of edges) {
    if (!successors.has(from)) successors.set(from, []);
    successors.get(from).push(to);
  }
  const reachable = new Set([entry.id]);
  for (const id of reachable)
    for (const next of successors.get(id) ?? []) reachable.add(next);
  for (const node of nodes) node.reachable = reachable.has(node.id);
  exit.reachable = reachable.has(exit.id);
  nodes.sort(
    (a, b) =>
      a.start - b.start ||
      compareText(a.kind, b.kind) ||
      compareText(a.id, b.id),
  );
  edges.sort(
    (a, b) =>
      compareText(a.from, b.from) ||
      compareText(a.kind, b.kind) ||
      compareText(a.to, b.to),
  );
  return {
    nodes: [entry, ...nodes, exit],
    edges,
    approximate: limitations.size > 0,
    truncated: false,
    limitations: [...limitations].sort(),
  };
}
