import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { buildControlFlowGraph } from "../src/control-flow.js";
import { inspectSourceMetrics } from "../src/analyzer.js";
import { renderControlFlowGraphs } from "../src/metrics.js";

function fixture(body, options) {
  const text = "// prefix\nfunction f(flag, x) {" + body + "}\n// suffix";
  const file = ts.createSourceFile(
    "sample.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const fn = file.statements[0];
  const graph = buildControlFlowGraph(fn, file, options);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = (n) => graph.edges.filter((e) => e.from === n.id);
  const named = (label) => graph.nodes.filter((n) => n.label === label);
  const find = (label) => {
    const n = named(label).find((n) => n.reachable) ?? named(label)[0];
    assert.ok(n, "Missing " + label);
    return n;
  };
  const follow = (node, kind) => {
    const edges = out(node).filter((e) =>
      kind ? e.kind === kind : !e.approximate,
    );
    assert.equal(
      edges.length,
      1,
      "ambiguous or missing edge for " + node.label + " " + (kind ?? ""),
    );
    return byId.get(edges[0].to);
  };
  // Follow a deterministic normal path, stopping at a fork or loop.
  const path = (node) => {
    const seen = new Set();
    while (!seen.has(node)) {
      seen.add(node);
      if (out(node).filter((e) => !e.approximate).length !== 1) break;
      node = follow(node);
    }
    return [...seen].map((n) => n.label);
  };
  return { graph, find, named, follow, path, out, byId, text, fn };
}

test("return resumes at exit through nested finally blocks", () => {
  const { path, find } = fixture(
    "try{try{return 1;}finally{inner();}}finally{outer();} after();",
  );
  const labels = path(find("return 1;"));
  assert.deepEqual(
    labels.filter((l) => l.endsWith("();")),
    ["inner();", "outer();"],
  );
  assert.equal(labels.at(-1), "exit");
  assert.equal(find("after();").reachable, false);
});

test("one cleanup body has distinct normal and return continuations", () => {
  const { path, find, named } = fixture(
    "try{if(flag)return 1; work();}finally{cleanup();} after();",
  );
  assert.ok(path(find("work();")).includes("after();"));
  const returning = path(find("return 1;"));
  assert.ok(returning.includes("cleanup();"));
  assert.ok(!returning.includes("after();"));
  const copies = named("cleanup();").filter((n) => n.reachable);
  assert.ok(copies.length >= 2);
  assert.equal(new Set(copies.map((n) => n.start)).size, 1);
  assert.equal(new Set(copies.map((n) => n.id)).size, copies.length);
});

test("a return from finally overrides a pending throw without visiting the outer handler", () => {
  const { path, find } = fixture(
    "try{try{throw 1;}finally{return 2;}}catch(e){wrong();} after();",
  );
  const walk = path(find("throw 1;"));
  assert.ok(walk.includes("return 2;"));
  assert.equal(walk.at(-1), "exit");
  assert.equal(find("wrong();").reachable, false);
  assert.equal(find("after();").reachable, false);
});

test("throws in a catch run its finally and propagate to the outer handler", () => {
  const { path, find } = fixture(
    "try{try{throw 1;}catch(e){throw 2;}finally{cleanup();}}catch(e){handled();} after();",
  );
  const labels = path(find("throw 1;"));
  assert.deepEqual(
    labels.filter((l) => l.endsWith(";")),
    ["throw 1;", "throw 2;", "cleanup();", "handled();", "after();"],
  );
});

test("implicit exceptions point to the closest handler and are marked approximate", () => {
  const { graph, find, follow, out, path } = fixture(
    "try{work();}catch(e){caught();}finally{cleanup();} after();",
  );
  const implicit = out(find("work();")).find((e) => e.kind === "exception");
  assert.equal(implicit.approximate, true);
  assert.equal(graph.approximate, true);
  assert.ok(path(follow(find("work();"), "exception")).includes("caught();"));
  assert.ok(!path(follow(find("work();"), "next")).includes("caught();"));
  assert.ok(
    path(follow(find("caught();"), "exception")).includes("cleanup();"),
  );
  assert.ok(!path(follow(find("caught();"), "exception")).includes("after();"));
});

test("labeled break leaves nested protected regions in order", () => {
  const { path, find } = fixture(
    "outer: while(flag){try{try{break outer;}finally{a();}}finally{b();}} after();",
  );
  assert.deepEqual(
    path(find("break outer;")).filter((l) => l.endsWith("();")),
    ["a();", "b();", "after();"],
  );
});

test("a labeled continue crosses only the required finally and runs the for update", () => {
  const { path, find, follow } = fixture(
    "try{a: b: for(let i=0;i<4;i++){try{continue a;}finally{tick();}}}finally{done();}",
  );
  const labels = path(find("continue a;"));
  assert.ok(labels.includes("tick();"));
  assert.ok(!labels.includes("done();"));
  assert.ok(!labels.includes("let i=0"));
  assert.equal(follow(find("i++")).label, "i<4");
  assert.equal(labels.at(-1), "i<4");
  assert.equal(follow(find("entry")).label, "try");
});

test("a break inside a protected block stays inside until normal completion", () => {
  const { path, find } = fixture(
    "try{label:{break label; never();} here();}finally{cleanup();}",
  );
  assert.deepEqual(
    path(find("break label;")).filter((l) => l.endsWith("();")),
    ["here();", "cleanup();"],
  );
  assert.equal(find("never();").reachable, false);
});

test("switch tests are ordered, fallthrough skips case evaluation and default can be in the middle", () => {
  const { path, find, follow } = fixture(
    "switch(x){case one(): first(); default: mid(); case two(): last(); break;} after();",
  );
  const first = path(find("first();"));
  assert.deepEqual(
    first.filter((l) => l.endsWith("();")),
    ["first();", "mid();", "last();", "after();"],
  );
  const second = follow(find("one()"), "no-match");
  assert.equal(second.label, "two()");
  assert.ok(path(follow(second, "no-match")).includes("mid();"));
  assert.ok(!path(follow(second, "match")).includes("mid();"));
});

test("a switch inside a do loop preserves the enclosing continue target", () => {
  const { find, follow, path } = fixture(
    "do{switch(x){case 1: continue; default: break;} body();}while(flag); after();",
  );
  assert.equal(follow(find("continue;"), "continue").label, "flag");
  assert.ok(path(find("break;")).includes("body();"));
  assert.ok(path(follow(find("flag"), "false")).includes("after();"));
});

test("a for loop runs its initializer once and an omitted condition has no false branch", () => {
  const { find, follow, out } = fixture(
    "for(init();;step()){continue;} unreachable();",
  );
  assert.equal(follow(find("entry")).label, "init()");
  assert.equal(follow(find("continue;")).label, "step()");
  const condition = follow(find("step()"));
  assert.equal(condition.id, follow(find("init()")).id);
  assert.ok(!out(condition).some((e) => e.kind === "false"));
  assert.equal(find("unreachable();").reachable, false);
});

test("IDs, spans, joins and edge endpoints are deterministic and function-local", () => {
  const body = "if(flag){a();}else{b();} fn(); function inner(){hidden();}";
  const { graph, byId, fn, text, find, follow } = fixture(body);
  assert.deepEqual(graph, fixture(body).graph);
  assert.equal(byId.size, graph.nodes.length);
  assert.equal(find("entry").start, fn.getStart());
  assert.equal(find("exit").end, fn.getEnd());
  assert.equal(follow(find("a();")).kind, "merge");
  assert.equal(follow(find("a();")).id, follow(find("b();")).id);
  assert.equal(text.slice(find("fn();").start, find("fn();").end), "fn();");
  assert.ok(!graph.nodes.some((n) => n.label === "hidden();"));
  for (const n of graph.nodes) {
    assert.ok(
      fn.getStart() <= n.start && n.start <= n.end && n.end <= fn.getEnd(),
    );
    assert.equal(typeof n.reachable, "boolean");
  }
  for (const e of graph.edges) {
    assert.ok(byId.has(e.from) && byId.has(e.to) && e.kind);
    assert.equal(typeof e.approximate, "boolean");
  }
});

test("limits fail explicitly with a bounded connected fallback", () => {
  for (const options of [
    { maxNodes: 5 },
    { maxEdges: 4 },
    { maxDepth: 2 },
    { maxWork: 3 },
  ]) {
    const body = "if(flag){while(x){if(x) break;}} after();";
    const { graph, byId } = fixture(body, options);
    assert.equal(graph.truncated, true);
    assert.equal(graph.approximate, true);
    assert.ok(graph.limitations.length > 0);
    assert.ok(graph.nodes.length <= (options.maxNodes ?? 4));
    assert.ok(
      graph.edges.every(
        (e) => e.approximate && byId.has(e.from) && byId.has(e.to),
      ),
    );
    assert.deepEqual(graph, fixture(body, options).graph);
  }
  assert.throws(() => fixture("return 1;", { maxNodes: 0 }), /limit/i);
});

test("metrics and Mermaid distinguish possible exceptions and definite transfers", () => {
  const metrics = inspectSourceMetrics(
    "function f(){try{return g();}catch(e){throw 1;}}",
    "example.ts",
  );
  const graph = metrics.functions[0].controlFlowGraph;
  const rendered = renderControlFlowGraphs({
    files: [{ filePath: "example.ts", metrics }],
  });
  assert.match(rendered, /-.->\|exception\|/);
  assert.match(rendered, /-->\|return\|/);
  assert.match(rendered, /-->\|throw\|/);
  assert.ok(graph.approximate);
  assert.equal(graph.truncated, false);
  assert.doesNotMatch(rendered, /undefined/);
});

test("a throw from finally replaces a pending return and reaches the enclosing catch", () => {
  const { find, path } = fixture(
    "try{try{return 1;}finally{throw 2;}}catch(err){caught();} done();",
  );
  assert.deepEqual(
    path(find("return 1;")).filter((l) => l.endsWith(";")),
    ["return 1;", "throw 2;", "caught();", "done();"],
  );
});

test("a throw bypasses no inner finally on its way to an outer catch", () => {
  const { find, path } = fixture(
    "try{try{throw 1;}finally{cleanup();}}catch(e){handle();} after();",
  );
  assert.deepEqual(
    path(find("throw 1;")).filter((l) => l.endsWith(";")),
    ["throw 1;", "cleanup();", "handle();", "after();"],
  );
});

test("a break in finally overrides continue and reaches the loop exit", () => {
  const { find, path } = fixture(
    "while(flag){try{continue;}finally{break;}} after();",
  );
  const labels = path(find("continue;"));
  assert.ok(labels.includes("break;"));
  assert.ok(!labels.includes("flag"));
  assert.ok(labels.includes("after();"));
});

test("for-in and for-of evaluate the collection once, including when continuing", () => {
  for (const mode of ["in", "of"]) {
    const { find, follow, path, graph } = fixture(
      "outer: for (const item " +
        mode +
        " items()){try{continue outer;}finally{tick();}} next();",
    );
    const collection = follow(find("entry"));
    const condition = follow(collection);
    assert.equal(collection.label, "items()");
    assert.equal(condition.label, "const item " + mode + " items()");
    assert.equal(path(find("continue outer;")).at(-1), condition.label);
    assert.ok(path(follow(condition, "false")).includes("next();"));
    assert.ok(graph.limitations.includes("iterator-protocol"));
  }
});

test("a switch with no default can skip every body", () => {
  const { find, follow, path } = fixture(
    "switch(x){case 1: a(); break; case 2: b();} after();",
  );
  const unmatched = follow(follow(find("1"), "no-match"), "no-match");
  assert.deepEqual(
    path(unmatched).filter((l) => l.endsWith("();")),
    ["after();"],
  );
});

test("a malformed transfer is explicit and never invents a definite successor", () => {
  const { graph, find, out } = fixture("break missing; after();");
  const transfer = out(find("break missing;"));
  assert.ok(graph.approximate);
  assert.ok(graph.limitations.includes("unresolved-transfer"));
  assert.equal(transfer.length, 1);
  assert.equal(transfer[0].approximate, true);
});

test("the default graph budget stops large and deeply nested inputs", () => {
  for (const [body, reason] of [
    ["x++;".repeat(4100), "maxNodes"],
    ["{".repeat(150) + "return 1;" + "}".repeat(150), "maxDepth"],
  ]) {
    const { graph } = fixture(body);
    assert.deepEqual(graph.limitations, [reason]);
    assert.equal(graph.truncated, true);
    assert.equal(graph.nodes.length, 2);
    assert.deepEqual(graph.edges, [
      { from: "entry", to: "exit", kind: "unknown", approximate: true },
    ]);
  }
});

test("body-less signatures are ignored and arrow returns retain their exact source range", () => {
  const source = "declare function f():void; const read = () => value();";
  const file = ts.createSourceFile(
    "arrow.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  assert.equal(buildControlFlowGraph(file.statements[0], file), undefined);
  const graph = buildControlFlowGraph(
    file.statements[1].declarationList.declarations[0].initializer,
    file,
  );
  const ret = graph.nodes.find((n) => n.kind === "return");
  assert.equal(source.slice(ret.start, ret.end), "value()");
  assert.ok(
    graph.edges.some(
      (e) =>
        e.from === ret.id &&
        e.to === "exit" &&
        e.kind === "return" &&
        !e.approximate,
    ),
  );
  assert.ok(
    graph.edges.some(
      (e) => e.from === ret.id && e.kind === "exception" && e.approximate,
    ),
  );
});
