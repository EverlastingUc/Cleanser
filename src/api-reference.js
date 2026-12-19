import fs from "node:fs/promises";
import ts from "typescript";

export async function renderApiReference() {
  const lines = [
    "# Cleanser API reference",
    "",
    "Generated from the public TypeScript declarations.",
    "",
  ];
  for (const [name, url] of [
    ["Plugin API", new URL("./plugin-api.d.ts", import.meta.url)],
    ["Language adapters", new URL("./language-adapters.d.ts", import.meta.url)],
  ]) {
    const source = await fs.readFile(url, "utf8");
    const tree = ts.createSourceFile(
      "api.d.ts",
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    if (tree.parseDiagnostics.length)
      throw new Error("Invalid public API declarations.");
    lines.push("## " + name, "");
    for (const statement of tree.statements) {
      if (
        !statement.modifiers?.some(
          (m) => m.kind === ts.SyntaxKind.ExportKeyword,
        )
      )
        continue;
      if (!statement.name) continue;
      const docs = ts
        .getJSDocCommentsAndTags(statement)
        .filter(ts.isJSDoc)
        .map((doc) => (typeof doc.comment === "string" ? doc.comment : ""))
        .filter(Boolean);
      lines.push(
        "### " + statement.name.getText(tree),
        "",
        ...docs.flatMap((doc) => [doc, ""]),
        "```ts",
        statement.getText(tree),
        "```",
        "",
      );
    }
  }
  return lines.join("\n");
}
