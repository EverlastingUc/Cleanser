import path from "node:path";
import { withLanguageSyntaxTree } from "./polyglot.js";

const field = (node, name) => node?.childForFieldName(name);
const children = (node) => node?.namedChildren ?? [];
const text = (node) => node?.text;

// Only accept simple literal routes; escapes, interpolation and concatenation
// require language-specific evaluation and are intentionally outside scope.
function simpleString(node) {
  if (!node) return undefined;
  const value = node.text;
  const match = /^(["'])([^\\\r\n]*)\1$/.exec(value);
  if (!match || match[2].includes(match[1])) return undefined;
  return match[2];
}

function pyImports(root) {
  const names = new Map();
  for (const node of children(root)) {
    if (node.type !== "import_from_statement") continue;
    const module = field(node, "module_name");
    for (const item of children(node)) {
      if (item.startIndex === module?.startIndex) continue;
      if (item.type === "aliased_import")
        names.set(text(field(item, "alias")), {
          module: text(module),
          name: text(field(item, "name")),
        });
      else if (item.type === "dotted_name")
        names.set(item.text, { module: text(module), name: item.text });
    }
  }
  return names;
}

function pyAssignments(root) {
  return children(root).flatMap((n) =>
    n.type === "expression_statement" &&
    n.firstNamedChild?.type === "assignment"
      ? [n.firstNamedChild]
      : [],
  );
}

function pyCall(node) {
  return node?.type === "call"
    ? { fn: field(node, "function"), args: children(field(node, "arguments")) }
    : undefined;
}

function pyKeyword(call, name) {
  return call?.args.find(
    (arg) =>
      arg.type === "keyword_argument" && text(field(arg, "name")) === name,
  );
}

function pyBound(imports, node, module, names) {
  if (node?.type !== "identifier") return false;
  const binding = imports.get(node.text);
  return binding?.module === module && names.includes(binding.name);
}

function django(ctx, root, file, source, evidence, report) {
  const imports = pyImports(root);
  if (
    [...imports.values()].some(
      (i) => i.module === "django" || i.module?.startsWith("django."),
    )
  )
    evidence(root, "Django import");
  const assignments = pyAssignments(root);
  const reassigned = new Set(assignments.map((a) => text(field(a, "left"))));
  for (const name of reassigned) imports.delete(name);
  if (/^(?:.*\/)?settings(?:\/[^/]+)?\.py$/.test(ctx.relative(file))) {
    for (const assignment of assignments) {
      const name = text(field(assignment, "left"));
      const value = field(assignment, "right");
      if (name === "DEBUG" && value?.type === "true") {
        evidence(assignment, "Django settings");
        report(
          value,
          "django-debug-enabled",
          "DEBUG is literally True in a settings file; review production configuration.",
          "review",
        );
      }
      if (
        name === "ALLOWED_HOSTS" &&
        ["list", "tuple"].includes(value?.type) &&
        children(value).some((n) => simpleString(n) === "*")
      )
        report(
          value,
          "django-wildcard-hosts",
          "ALLOWED_HOSTS includes a literal wildcard; review host validation for deployment.",
          "review",
        );
    }
  }
  for (const assignment of assignments) {
    if (text(field(assignment, "left")) !== "urlpatterns") continue;
    const value = field(assignment, "right");
    if (!["list", "tuple"].includes(value?.type)) continue;
    const seen = new Set();
    for (const entry of children(value)) {
      const call = pyCall(entry);
      if (
        !call ||
        !pyBound(imports, call.fn, "django.urls", ["path", "re_path"])
      )
        continue;
      const route = simpleString(call.args[0]);
      if (route === undefined) continue;
      evidence(entry, "Django literal URL pattern");
      const key = imports.get(call.fn.text).name + "\0" + route;
      if (seen.has(key))
        report(
          entry,
          "django-duplicate-url",
          "urlpatterns contains the same literal URL pattern more than once; review route ordering.",
          "review",
        );
      seen.add(key);
    }
  }
}

function flask(ctx, root, file, source, evidence, report) {
  const imports = pyImports(root);
  if (
    [...imports.values()].some(
      (i) => i.module === "flask" || i.module?.startsWith("flask."),
    )
  )
    evidence(root, "Flask import");
  const assignments = pyAssignments(root);
  const counts = new Map();
  for (const a of assignments) {
    const name = text(field(a, "left"));
    counts.set(name, (counts.get(name) ?? 0) + 1);
    imports.delete(name);
  }
  const receivers = new Set();
  for (const a of assignments) {
    const lhs = field(a, "left");
    const call = pyCall(field(a, "right"));
    if (
      lhs?.type === "identifier" &&
      counts.get(lhs.text) === 1 &&
      pyBound(imports, call?.fn, "flask", ["Flask", "Blueprint"])
    ) {
      receivers.add(lhs.text);
      evidence(a, "Flask application or blueprint");
    }
  }
  const seen = new Set();
  function receiver(call) {
    const fn = call?.fn;
    if (fn?.type !== "attribute") return undefined;
    const object = text(field(fn, "object"));
    return receivers.has(object)
      ? { object, method: text(field(fn, "attribute")) }
      : undefined;
  }
  for (const node of children(root)) {
    if (node.type === "expression_statement") {
      const call = pyCall(node.firstNamedChild);
      const pair = receiver(call);
      if (
        pair?.method === "run" &&
        field(pyKeyword(call, "debug"), "value")?.type === "true"
      )
        report(
          node,
          "flask-debug-enabled",
          "Flask application run explicitly enables debug mode; review deployment configuration.",
          "review",
        );
    }
    if (node.type !== "decorated_definition") continue;
    for (const decorator of children(node).filter(
      (n) => n.type === "decorator",
    )) {
      const call = pyCall(decorator.firstNamedChild);
      const pair = receiver(call);
      if (
        !pair ||
        !["route", "get", "post", "put", "patch", "delete"].includes(
          pair.method,
        )
      )
        continue;
      const route = simpleString(call.args[0]);
      if (route === undefined) continue;
      let methods = [
        pair.method === "route" ? "GET" : pair.method.toUpperCase(),
      ];
      const methodsArg = pyKeyword(call, "methods");
      if (methodsArg) {
        const value = field(methodsArg, "value");
        if (!["list", "tuple"].includes(value?.type)) continue;
        methods = children(value).map(simpleString);
        if (methods.some((v) => v === undefined)) continue;
      }
      evidence(decorator, "Flask literal route");
      for (const method of new Set(methods.map((m) => m.toUpperCase()))) {
        const key = pair.object + "\0" + method + "\0" + route;
        if (seen.has(key))
          report(
            decorator,
            "flask-duplicate-route",
            "Application or blueprint repeats a literal path and HTTP method; review route dispatch.",
            "review",
          );
        seen.add(key);
      }
    }
  }
}

function laravel(ctx, root, file, source, evidence, report) {
  if (!/^routes\//.test(ctx.relative(file))) return;
  const aliases = new Set();
  for (const n of children(root)) {
    if (n.type !== "namespace_use_declaration") continue;
    const match =
      /^use\s+\\?Illuminate\\Support\\Facades\\Route(?:\s+as\s+([A-Za-z_]\w*))?\s*;$/i.exec(
        n.text,
      );
    if (match) aliases.add(match[1] ?? "Route");
  }
  if (!aliases.size) return;
  evidence(root, "Laravel route facade import");
  const seen = new Set();
  // Only top-level registrations: nested route groups can alter prefixes.
  for (const statement of children(root)) {
    if (statement.type !== "expression_statement") continue;
    const call = statement.firstNamedChild;
    if (
      call?.type !== "scoped_call_expression" ||
      !aliases.has(text(field(call, "scope")))
    )
      continue;
    const method = text(field(call, "name"))?.toLowerCase();
    if (
      !["get", "post", "put", "patch", "delete", "options", "any"].includes(
        method,
      )
    )
      continue;
    const args = children(field(call, "arguments"));
    const route = simpleString(args[0]?.firstNamedChild);
    if (route === undefined) continue;
    evidence(call, "Laravel literal route");
    const key = method + "\0" + route;
    if (seen.has(key))
      report(
        call,
        "laravel-duplicate-route",
        "Top-level Route facade registrations repeat the same HTTP method and path; review dispatch.",
        "review",
      );
    seen.add(key);
  }
}

function spring(ctx, root, file, source, evidence, report) {
  const imports = children(root)
    .filter((n) => n.type === "import_declaration")
    .map((n) => n.text.replace(/\s/g, ""));
  const annotationNames = new Set();
  const names = [
    "RestController",
    "RequestMapping",
    "GetMapping",
    "PostMapping",
    "PutMapping",
    "PatchMapping",
    "DeleteMapping",
  ];
  for (const name of names)
    if (
      imports.includes(
        "importorg.springframework.web.bind.annotation." + name + ";",
      ) ||
      imports.includes("importorg.springframework.web.bind.annotation.*;")
    )
      annotationNames.add(name);
  if (!annotationNames.size) return;
  evidence(root, "Spring web annotation import");
  function annotations(node) {
    return children(children(node).find((n) => n.type === "modifiers")).filter(
      (n) =>
        ["annotation", "marker_annotation"].includes(n.type) &&
        annotationNames.has(text(field(n, "name"))),
    );
  }
  function route(annotation) {
    const args = field(annotation, "arguments");
    if (!args || !args.namedChildCount) return "";
    if (args.namedChildCount !== 1) return undefined;
    const item = args.firstNamedChild;
    if (item.type === "element_value_pair") {
      if (!["value", "path"].includes(text(field(item, "key"))))
        return undefined;
      return simpleString(field(item, "value"));
    }
    return simpleString(item);
  }
  for (const cls of children(root).filter(
    (n) => n.type === "class_declaration",
  )) {
    if (
      !annotations(cls).some((n) => text(field(n, "name")) === "RestController")
    )
      continue;
    evidence(cls, "Spring REST controller");
    const seen = new Set();
    for (const method of children(field(cls, "body")).filter(
      (n) => n.type === "method_declaration",
    )) {
      for (const anno of annotations(method)) {
        const verb = text(field(anno, "name"));
        if (
          ![
            "GetMapping",
            "PostMapping",
            "PutMapping",
            "PatchMapping",
            "DeleteMapping",
          ].includes(verb)
        )
          continue;
        const routePath = route(anno);
        if (routePath === undefined) continue;
        const key = verb + "\0" + routePath;
        if (seen.has(key))
          report(
            anno,
            "spring-duplicate-mapping",
            "REST controller repeats an HTTP mapping with the same literal path; review dispatch.",
            "review",
          );
        seen.add(key);
      }
    }
  }
}

function dotnet(ctx, root, file, source, evidence, report) {
  const declarations = [];
  const calls = [];
  for (const item of children(root).filter(
    (n) => n.type === "global_statement",
  )) {
    const statement = item.firstNamedChild;
    if (statement?.type === "local_declaration_statement") {
      const dec = statement.firstNamedChild;
      declarations.push(
        ...children(dec).filter((n) => n.type === "variable_declarator"),
      );
    } else if (
      statement?.type === "expression_statement" &&
      statement.firstNamedChild?.type === "invocation_expression"
    )
      calls.push(statement.firstNamedChild);
  }
  function invoke(node) {
    if (node?.type !== "invocation_expression") return undefined;
    const fn = field(node, "function");
    if (fn?.type !== "member_access_expression") return undefined;
    return {
      receiver: text(field(fn, "expression")),
      method: text(field(fn, "name")),
      args: children(field(node, "arguments")),
    };
  }
  const builders = new Set(),
    applications = new Set();
  for (const d of declarations) {
    const call = invoke(
      children(d).find((n) => n.type === "invocation_expression"),
    );
    const name = text(field(d, "name"));
    if (call?.receiver === "WebApplication" && call.method === "CreateBuilder")
      builders.add(name);
    if (builders.has(call?.receiver) && call?.method === "Build") {
      applications.add(name);
      evidence(d, "ASP.NET minimal application");
    }
  }
  const seen = new Set();
  for (const callNode of calls) {
    const call = invoke(callNode);
    if (
      !call ||
      !applications.has(call.receiver) ||
      !["MapGet", "MapPost", "MapPut", "MapPatch", "MapDelete"].includes(
        call.method,
      )
    )
      continue;
    const route = simpleString(call.args[0]?.firstNamedChild);
    if (route === undefined) continue;
    evidence(callNode, "ASP.NET minimal route");
    const key = call.receiver + "\0" + call.method + "\0" + route;
    if (seen.has(key))
      report(
        callNode,
        "dotnet-duplicate-route",
        "Minimal API application repeats a literal HTTP method and path; review endpoint dispatch.",
        "review",
      );
    seen.add(key);
  }
}

function cargo(ctx, root, file, source, evidence, report) {
  if (!/^src\/(?:lib|main)\.rs$/.test(ctx.relative(file))) return;
  let attributed = false;
  for (const node of children(root)) {
    if (node.type === "attribute_item") {
      attributed = true;
      continue;
    }
    if (node.type === "line_comment" || node.type === "block_comment") continue;
    if (node.type === "mod_item" && !field(node, "body") && !attributed) {
      const name = text(field(node, "name"));
      if (name && /^[A-Za-z_]\w*$/.test(name)) {
        evidence(node, "Rust external module declaration");
        if (
          ctx.target(file, name + ".rs") === false &&
          ctx.target(file, name + "/mod.rs") === false
        )
          report(
            node,
            "cargo-missing-module",
            "Crate root declares an external module with no matching source file in the scanned project.",
            "review",
          );
      }
    }
    attributed = false;
  }
}

function go(ctx, root, file, source, evidence, report) {
  const base = path.posix.basename(file);
  // Build-tagged and filename-specific variants may legally use distinct packages.
  if (base.includes("_") || /\/\/(?:go:build|\s*\+build)\b/.test(source))
    return;
  const clause = children(root).find((n) => n.type === "package_clause");
  const name = clause?.firstNamedChild?.text;
  if (!name) return;
  evidence(clause, "Go package declaration");
  const directory = path.posix.dirname(file);
  const previous = ctx.packageNames.get(directory);
  if (previous && previous !== name)
    report(
      clause,
      "go-mixed-package-names",
      "Ordinary Go source files in this directory declare different package names.",
    );
  else ctx.packageNames.set(directory, name);
}

const rules = new Map([
  [231, [".py", django]],
  [232, [".py", flask]],
  [233, [".php", laravel]],
  [234, [".java", spring]],
  [235, [".cs", dotnet]],
  [236, [".rs", cargo]],
  [237, [".go", go]],
]);

export async function inspectFrameworkNative(ctx, file, source) {
  const rule = rules.get(ctx.id);
  if (!rule || path.extname(file).toLowerCase() !== rule[0]) return;
  const result = await withLanguageSyntaxTree(source, file, (root) => {
    const evidence = (node, kind) =>
      ctx.evidence(file, source, node.startIndex, kind, node.startPosition);
    const report = (node, ruleId, message, confidence = "high") =>
      ctx.report(
        file,
        source,
        node.startIndex,
        ruleId,
        message,
        confidence,
        node.startPosition,
      );
    rule[1](ctx, root, file, source, evidence, report);
    return true;
  });
  if (!result) ctx.skip(file, "Invalid or unsupported source syntax.");
}
