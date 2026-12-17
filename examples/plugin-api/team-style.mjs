import ts from "typescript";
import { definePlugin, defineRule } from "cleanser/plugin-api";

function collectTypeScriptFindings(source, context, accepts, message) {
  const sourceFile = ts.createSourceFile(
    context.filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const findings = [];

  function visit(node) {
    if (accepts(node)) {
      findings.push({
        start: node.getStart(sourceFile),
        end: node.getEnd(),
        message,
      });
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return findings;
}

const noDebugger = defineRule({
  id: "no-debugger",
  description: "Avoid debugger statements in committed source.",
  severity: "warning",
  check(source, context) {
    return collectTypeScriptFindings(
      source,
      context,
      ts.isDebuggerStatement,
      "Remove the debugger statement or guard it behind local development tooling.",
    );
  },
});

const noConsoleCalls = defineRule({
  id: "no-console",
  description: "Avoid direct console logging in application code.",
  severity: "warning",
  check(source, context) {
    return collectTypeScriptFindings(
      source,
      context,
      (node) =>
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "console" &&
        ["log", "warn", "error"].includes(node.expression.name.text),
      "Use the project's configured logger instead of a direct console call.",
    );
  },
});

export const teamStyle = definePlugin({
  name: "team-style",
  dependencies: ["typescript"],
  rules: [noDebugger, noConsoleCalls],
});
