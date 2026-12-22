import ts from "typescript";
import path from "node:path";

const JS = /\.[cm]?[jt]sx?$/i;
function walk(root) {
  const nodes = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    nodes.push(node);
    const children = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    stack.push(...children.reverse());
  }
  return nodes;
}

function literal(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function member(node) {
  if (
    !node ||
    !ts.isPropertyAccessExpression(node) ||
    !ts.isIdentifier(node.expression)
  )
    return undefined;
  return [node.expression.text, node.name.text];
}

function property(object, name) {
  return object && ts.isObjectLiteralExpression(object)
    ? object.properties.find(
        (p) =>
          ts.isPropertyAssignment(p) &&
          p.name &&
          (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
          p.name.text === name,
      )?.initializer
    : undefined;
}

// Avoid applying imported symbol checks to shadowed or reassigned locals.
function bindingCounts(nodes) {
  const counts = new Map();
  function count(name) {
    if (!name) return;
    if (ts.isIdentifier(name))
      counts.set(name.text, (counts.get(name.text) ?? 0) + 1);
    else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name))
      for (const element of name.elements)
        if (ts.isBindingElement(element)) count(element.name);
  }
  for (const node of nodes) {
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node) ||
      ts.isImportClause(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportSpecifier(node)
    )
      count(node.name);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(node.left)
    )
      count(node.left);
  }
  return counts;
}

function imports(nodes, counts) {
  const modules = new Set();
  const bindings = new Map();
  for (const node of nodes) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const module = node.moduleSpecifier.text;
      modules.add(module);
      const clause = node.importClause;
      if (!clause || clause.isTypeOnly) continue;
      function add(name, original) {
        if (name && counts.get(name.text) === 1)
          bindings.set(name.text, { module, original });
      }
      add(clause.name, "default");
      const named = clause.namedBindings;
      if (named && ts.isNamespaceImport(named)) add(named.name, "*");
      if (named && ts.isNamedImports(named))
        for (const spec of named.elements)
          if (!spec.isTypeOnly)
            add(spec.name, (spec.propertyName ?? spec.name).text);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      counts.get(node.name.text) === 1 &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "require" &&
      !counts.has("require")
    ) {
      const module = literal(node.initializer.arguments[0]);
      if (module) {
        modules.add(module);
        bindings.set(node.name.text, { module, original: "*" });
      }
    }
  }
  return { modules, bindings };
}

function importedName(expression, bindings, module) {
  if (!expression) return undefined;
  if (ts.isIdentifier(expression)) {
    const value = bindings.get(expression.text);
    return value?.module === module ? value.original : undefined;
  }
  const pair = member(expression);
  if (pair) {
    const value = bindings.get(pair[0]);
    if (value?.module === module && ["*", "default"].includes(value.original))
      return pair[1];
  }
}

function decorators(node, bindings, module) {
  return (
    ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []
  ).flatMap((d) => {
    const call = d.expression;
    const name = importedName(
      ts.isCallExpression(call) ? call.expression : call,
      bindings,
      module,
    );
    return name
      ? [
          {
            name,
            node: d,
            args: ts.isCallExpression(call) ? call.arguments : [],
          },
        ]
      : [];
  });
}

function isConditional(call) {
  for (let n = call.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n)) return false;
    if (ts.isIfStatement(n) && call.pos >= n.thenStatement.pos) return true;
    if (ts.isConditionalExpression(n) && call.pos >= n.whenTrue.pos)
      return true;
    if (ts.isIterationStatement(n, false) && call.pos >= n.statement.pos)
      return true;
    if (
      ts.isBinaryExpression(n) &&
      [
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(n.operatorToken.kind) &&
      call.pos >= n.right.pos
    )
      return true;
  }
  return false;
}

function staticRouteKey(method, route) {
  return typeof route === "string" && route.startsWith("/")
    ? method + "\0" + route
    : undefined;
}

export function inspectFrameworkJavaScript(ctx, file, source) {
  if (!JS.test(file)) return;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length)
    return ctx.skip(
      file,
      "Invalid or unsupported JavaScript/TypeScript syntax.",
    );
  const nodes = walk(tree);
  const counts = bindingCounts(nodes);
  const { modules, bindings } = imports(nodes, counts);
  const offset = (node) => node.getStart(tree);
  const { id } = ctx;
  const report = (node, rule, message, confidence = "high") =>
    ctx.report(file, source, offset(node), rule, message, confidence);
  const evidence = (node, kind) =>
    ctx.evidence(file, source, offset(node), kind);

  if (id === 223) {
    if (modules.has("react")) evidence(tree, "React import");
    for (const node of nodes) {
      if (ts.isCallExpression(node)) {
        const name = importedName(node.expression, bindings, "react");
        if (/^use[A-Z]/.test(name ?? "") && isConditional(node)) {
          evidence(node, "React hook");
          report(
            node,
            "react-conditional-hook",
            "A React hook is called in a conditional branch or loop; review hook ordering.",
          );
        }
      }
      if (
        ts.isJsxAttribute(node) &&
        node.name.getText(tree) === "dangerouslySetInnerHTML"
      ) {
        evidence(node, "React JSX raw HTML");
        report(
          node,
          "react-raw-html",
          "Review raw HTML passed to dangerouslySetInnerHTML for trusted or sanitized input.",
          "review",
        );
      }
    }
  } else if (id === 224) {
    const relative = ctx.relative(file);
    const app = /^(?:src\/)?app\//.test(relative);
    const entry = /(?:^|\/)(?:page|layout|route)\.[cm]?[jt]sx?$/.test(relative);
    if (app && entry) evidence(tree, "Next.js App Router entry");
    if ([...modules].some((m) => m === "next" || m.startsWith("next/")))
      evidence(tree, "Next.js import");
    let client = false;
    for (const statement of tree.statements) {
      if (
        !ts.isExpressionStatement(statement) ||
        !ts.isStringLiteral(statement.expression)
      )
        break;
      if (statement.expression.text === "use client") client = true;
    }
    for (const node of nodes) {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const module = node.moduleSpecifier.text;
        if (app && module === "next/router")
          report(
            node,
            "next-app-router-import",
            "App Router file imports next/router; review using next/navigation instead.",
            "review",
          );
        if (client && ["next/headers", "server-only"].includes(module))
          report(
            node,
            "next-client-server-import",
            "A client component imports a server-only module.",
          );
      }
      if (
        app &&
        entry &&
        ts.isFunctionDeclaration(node) &&
        node.name &&
        ["getServerSideProps", "getStaticProps", "getStaticPaths"].includes(
          node.name.text,
        ) &&
        node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      )
        report(
          node,
          "next-pages-data-hook",
          "Pages Router data-fetching export is present in an App Router entry.",
        );
    }
  } else if (id === 226) {
    if (modules.has("@angular/core")) evidence(tree, "Angular core import");
    for (const node of nodes) {
      if (!ts.isClassDeclaration(node)) continue;
      for (const d of decorators(node, bindings, "@angular/core")) {
        if (d.name !== "Component") continue;
        evidence(d.node, "Angular component");
        const object = d.args[0];
        const templateUrl = property(object, "templateUrl");
        if (templateUrl && property(object, "template"))
          report(
            d.node,
            "angular-template-conflict",
            "Component declares both template and templateUrl; review the conflicting template settings.",
          );
        const styleUrls = property(object, "styleUrls");
        const references = [
          templateUrl,
          property(object, "styleUrl"),
          ...(styleUrls && ts.isArrayLiteralExpression(styleUrls)
            ? styleUrls.elements
            : []),
        ];
        for (const ref of references) {
          const value = literal(ref);
          if (value !== undefined && ctx.target(file, value) === false)
            report(
              ref,
              "angular-missing-resource",
              "Component references a literal template or style file missing from the scanned project.",
              "review",
            );
        }
      }
    }
  } else if (id === 228) {
    const esm =
      /\.[m][jt]s$/i.test(file) ||
      (ctx.packageType === "module" && /\.[jt]sx?$/i.test(file));
    if ([...modules].some((m) => m.startsWith("node:")))
      evidence(tree, "Node.js builtin import");
    if (!esm) return;
    evidence(tree, "Node.js ES module");
    for (const node of nodes) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        !counts.has("require")
      )
        report(
          node,
          "node-esm-require",
          "A bare CommonJS require call appears in an ES module. Review module loading.",
          "review",
        );
      const pair = member(node);
      if (
        pair?.[0] === "module" &&
        pair[1] === "exports" &&
        !counts.has("module")
      )
        report(
          node,
          "node-esm-module-exports",
          "CommonJS module.exports appears in an ES module.",
          "review",
        );
    }
  } else if (id === 229) {
    if (modules.has("express")) evidence(tree, "Express import");
    const receivers = new Set();
    for (const node of nodes)
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        counts.get(node.name.text) === 1 &&
        node.initializer &&
        ts.isCallExpression(node.initializer)
      ) {
        const name = importedName(
          node.initializer.expression,
          bindings,
          "express",
        );
        if (["default", "*", "Router"].includes(name)) {
          receivers.add(node.name.text);
          evidence(node, "Express application or router");
        }
      }
    const seen = new Set();
    for (const statement of tree.statements) {
      if (
        !ts.isExpressionStatement(statement) ||
        !ts.isCallExpression(statement.expression)
      )
        continue;
      const call = statement.expression;
      const pair = member(call.expression);
      if (
        !pair ||
        !receivers.has(pair[0]) ||
        ![
          "get",
          "post",
          "put",
          "patch",
          "delete",
          "all",
          "options",
          "head",
        ].includes(pair[1])
      )
        continue;
      const key = staticRouteKey(
        pair[0] + ":" + pair[1],
        literal(call.arguments[0]),
      );
      if (!key) continue;
      evidence(call, "Express literal route");
      if (call.arguments.length < 2)
        report(
          call,
          "express-route-no-handler",
          "Express literal route has no handler argument; review whether this registration is intended.",
          "review",
        );
      else if (seen.has(key))
        report(
          call,
          "express-duplicate-route",
          "The same receiver, HTTP method and literal route are registered more than once in this file.",
          "review",
        );
      seen.add(key);
    }
  } else if (id === 230) {
    if ([...modules].some((m) => m.startsWith("@nestjs/")))
      evidence(tree, "NestJS import");
    for (const node of nodes) {
      if (!ts.isClassDeclaration(node)) continue;
      const list = decorators(node, bindings, "@nestjs/common");
      if (list.some((d) => d.name === "Controller")) {
        evidence(node, "NestJS controller");
        const seen = new Set();
        for (const member of node.members)
          for (const d of decorators(member, bindings, "@nestjs/common")) {
            if (
              ![
                "Get",
                "Post",
                "Put",
                "Patch",
                "Delete",
                "Head",
                "Options",
                "All",
              ].includes(d.name)
            )
              continue;
            const route = d.args.length ? literal(d.args[0]) : "";
            if (route === undefined) continue;
            const key = d.name + "\0" + route;
            if (seen.has(key))
              report(
                d.node,
                "nest-duplicate-route",
                "Controller declares the same literal method and route more than once.",
                "review",
              );
            seen.add(key);
          }
      }
      for (const d of list.filter((x) => x.name === "Module")) {
        evidence(d.node, "NestJS module");
        for (const name of ["imports", "controllers", "providers", "exports"]) {
          const array = property(d.args[0], name);
          if (!array || !ts.isArrayLiteralExpression(array)) continue;
          const seen = new Set();
          for (const value of array.elements)
            if (ts.isIdentifier(value)) {
              if (seen.has(value.text))
                report(
                  value,
                  "nest-duplicate-module-entry",
                  "Module metadata repeats a direct identifier in its " +
                    name +
                    " array.",
                  "review",
                );
              seen.add(value.text);
            }
        }
      }
    }
  }
}

export async function inspectFrameworkComponent(ctx, file, source) {
  if (ctx.id === 225 && path.extname(file).toLowerCase() === ".vue") {
    const prettier = await import("prettier");
    const { ast } = await prettier.__debug.parse(source, { parser: "vue" });
    const template = ast.children?.find(
      (n) => n.kind === "element" && n.name === "template",
    );
    if (!template) return;
    ctx.evidence(
      file,
      source,
      template.sourceSpan.start.offset,
      "Vue template",
    );
    const stack = [...(template.children ?? [])];
    while (stack.length) {
      const node = stack.pop();
      if (node.kind !== "element") continue;
      const attrs = new Map((node.attrs ?? []).map((a) => [a.name, a]));
      const offset = node.sourceSpan.start.offset;
      if (attrs.has("v-for") && attrs.has("v-if"))
        ctx.report(
          file,
          source,
          offset,
          "vue-for-if",
          "v-for and v-if share an element; review directive precedence and move filtering into a separate expression.",
          "review",
        );
      if (
        attrs.has("v-for") &&
        !["key", ":key", "v-bind:key"].some((k) => attrs.has(k)) &&
        !attrs.has("v-bind")
      )
        ctx.report(
          file,
          source,
          offset,
          "vue-unkeyed-list",
          "v-for has no explicit key binding; review identity when the list changes.",
          "review",
        );
      if (attrs.has("v-html"))
        ctx.report(
          file,
          source,
          offset,
          "vue-raw-html",
          "Review v-html input for trusted or sanitized HTML.",
          "review",
        );
      stack.push(...(node.children ?? []).reverse());
    }
  } else if (ctx.id === 227 && path.extname(file).toLowerCase() === ".svelte") {
    const { parse } = await import("svelte/compiler");
    const ast = parse(source, { modern: true });
    ctx.evidence(file, source, 0, "Svelte component");
    const stack = [ast.fragment];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (node.type === "EachBlock" && !node.key)
        ctx.report(
          file,
          source,
          node.start,
          "svelte-unkeyed-each",
          "Each block has no explicit key; review identity when the list changes.",
          "review",
        );
      if (node.type === "HtmlTag")
        ctx.report(
          file,
          source,
          node.start,
          "svelte-raw-html",
          "Review {@html} input for trusted or sanitized HTML.",
          "review",
        );
      for (const key of [
        "nodes",
        "fragment",
        "body",
        "fallback",
        "consequent",
        "alternate",
        "pending",
        "then",
        "catch",
      ]) {
        const child = node[key];
        if (Array.isArray(child)) stack.push(...child);
        else if (child && typeof child === "object") stack.push(child);
      }
    }
  }
}
