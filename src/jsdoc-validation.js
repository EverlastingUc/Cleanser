import ts from "typescript";

// A diagnostic location compatible with the analyzer's finding builder.
function location(start, end) {
  return { getStart: () => start, getEnd: () => end };
}

function signatureFor(node) {
  if (ts.isFunctionLike(node)) return node;
  if (ts.isVariableStatement(node)) {
    const declarations = node.declarationList.declarations;
    if (declarations.length !== 1) return undefined;
    node = declarations[0];
  }
  if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
    let value = node.initializer;
    while (value && ts.isParenthesizedExpression(value))
      value = value.expression;
    if (value && ts.isFunctionLike(value)) return value;
  }
  return undefined;
}

// TypeScript parses JSDoc even in JavaScript files without enabling checkJs.
// Keep extension tags valid and avoid guessing names for destructured parameters.
export function validateJSDoc(sourceFile, push) {
  function reportDiagnostic(diagnostic) {
    if (diagnostic.category !== ts.DiagnosticCategory.Error) return;
    const start = diagnostic.start ?? 0;
    push(
      "invalid-jsdoc",
      location(
        start,
        Math.min(sourceFile.end, start + (diagnostic.length ?? 0)),
      ),
      ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    );
  }

  for (const diagnostic of sourceFile.jsDocDiagnostics ?? [])
    reportDiagnostic(diagnostic);
  const needsCommentParsing = ![ts.ScriptKind.JS, ts.ScriptKind.JSX].includes(
    sourceFile.scriptKind,
  );

  function visit(node) {
    const signature = signatureFor(node);
    for (const doc of node.jsDoc ?? []) {
      // TypeScript files retain JSDoc nodes but omit parser diagnostics.
      if (needsCommentParsing) {
        const parsed = ts.parseIsolatedJSDocComment(
          sourceFile.text,
          doc.pos,
          doc.end - doc.pos,
        );
        for (const diagnostic of parsed?.diagnostics ?? [])
          reportDiagnostic(diagnostic);
      }
      const parameters = signature?.parameters ?? [];
      const named = new Set(
        parameters
          .filter((p) => ts.isIdentifier(p.name))
          .map((p) => p.name.text),
      );
      const destructured = parameters.some((p) => !ts.isIdentifier(p.name));
      const seen = new Set();
      for (const tag of doc.tags ?? []) {
        if (!ts.isJSDocParameterTag(tag)) continue;
        const name = tag.name.getText(sourceFile);
        // A nested property describes a parameter and has its own identity.
        if (!name) continue; // The parser already reports a missing name.
        if (seen.has(name)) {
          push("invalid-jsdoc", tag, `Duplicate @param name: ${name}.`);
          continue;
        }
        seen.add(name);
        const root = name.split(/[.[]/, 1)[0];
        if (signature && !named.has(root) && !destructured) {
          push(
            "invalid-jsdoc",
            tag,
            `@param ${name} does not match a parameter.`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
}
