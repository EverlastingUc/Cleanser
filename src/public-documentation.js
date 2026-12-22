import ts from "typescript";

// Only declarations belonging to this source file are checked. Re-exports
// resolve to their defining file, which is checked during its own scan.
export function publicDocumentationTargets(sourceFile, checker) {
  const targets = new Map();
  const seen = new Set();
  function add(node, kind) {
    if (!node || node.getSourceFile() !== sourceFile) return;
    targets.set(node, kind);
  }
  function visible(node) {
    const modifiers = ts.canHaveModifiers(node)
      ? (ts.getModifiers(node) ?? [])
      : [];
    return (
      !modifiers.some(
        (m) =>
          m.kind === ts.SyntaxKind.PrivateKeyword ||
          m.kind === ts.SyntaxKind.ProtectedKeyword,
      ) && !(node.name && ts.isPrivateIdentifier(node.name))
    );
  }
  function members(list) {
    for (const member of list) {
      if (!visible(member)) continue;
      if (
        ts.isMethodDeclaration(member) ||
        ts.isMethodSignature(member) ||
        ts.isConstructorDeclaration(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member) ||
        ts.isCallSignatureDeclaration(member) ||
        ts.isConstructSignatureDeclaration(member)
      )
        add(member, "function");
      else if (
        ts.isPropertyDeclaration(member) ||
        ts.isPropertySignature(member) ||
        ts.isIndexSignatureDeclaration(member) ||
        ts.isEnumMember(member)
      )
        add(member, "public");
    }
  }
  function declaration(node) {
    if (node.getSourceFile() !== sourceFile) return;
    if (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
      let parent = node;
      while (parent && !ts.isVariableStatement(parent)) parent = parent.parent;
      add(parent, "public");
    } else if (ts.isFunctionDeclaration(node)) add(node, "function");
    else if (ts.isClassDeclaration(node)) {
      add(node, "function");
      members(node.members);
    } else if (ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) {
      add(node, "public");
      members(node.members);
    } else if (ts.isTypeAliasDeclaration(node)) {
      add(node, "public");
      if (ts.isTypeLiteralNode(node.type)) members(node.type.members);
    } else if (ts.isModuleDeclaration(node)) add(node, "public");
    else if (ts.isExportAssignment(node)) add(node, "public");
    else if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      // CommonJS assignments have no declaration statement of their own.
      let parent = node;
      while (
        parent &&
        !ts.isExpressionStatement(parent) &&
        !ts.isSourceFile(parent)
      )
        parent = parent.parent;
      if (parent && ts.isExpressionStatement(parent)) add(parent, "public");
    }
  }
  function exportsOf(symbol) {
    if (!symbol || seen.has(symbol)) return;
    seen.add(symbol);
    for (const exported of checker.getExportsOfModule(symbol)) {
      const resolved =
        exported.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(exported)
          : exported;
      const declarations = (resolved.declarations ?? []).filter(
        (d) => d.getSourceFile() === sourceFile,
      );
      // Overload implementations are not a separate public signature.
      const signatures = declarations.filter(
        (d) => ts.isFunctionDeclaration(d) && !d.body,
      );
      for (const item of signatures.length ? signatures : declarations)
        declaration(item);
      if (declarations.some(ts.isModuleDeclaration)) exportsOf(resolved);
    }
  }
  exportsOf(checker.getSymbolAtLocation(sourceFile) ?? sourceFile.symbol);
  if (!sourceFile.commonJsModuleIndicator) return targets;
  // TypeScript does not expose object-literal CommonJS exports as named symbols.
  for (const statement of sourceFile.statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isBinaryExpression(statement.expression) ||
      statement.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    )
      continue;
    const left = statement.expression.left;
    if (left.getText(sourceFile) === "module.exports") {
      const right = statement.expression.right;
      if (ts.isObjectLiteralExpression(right)) {
        for (const prop of right.properties) {
          if (
            ts.isPropertyAssignment(prop) ||
            ts.isShorthandPropertyAssignment(prop)
          )
            add(prop, "public");
          else if (ts.isMethodDeclaration(prop) && visible(prop))
            add(prop, "function");
        }
      } else add(statement, "public");
    }
  }
  return targets;
}
