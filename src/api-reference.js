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

/** Render a self-contained, offline HTML reference from the public declarations. */
export async function renderApiSite() {
  const markdown = await renderApiReference();
  const escape = (text) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const content = [];
  const links = [];
  let code = false;
  let index = 0;
  for (const line of markdown.split("\n")) {
    if (line === "```ts") {
      code = true;
      content.push("<pre><code>");
    } else if (line === "```" && code) {
      code = false;
      content.push("</code></pre>");
    } else if (code) {
      content.push(escape(line));
    } else if (line.startsWith("### ")) {
      const title = line.slice(4);
      const id = "api-" + ++index;
      links.push(`<li><a href="#${id}">${escape(title)}</a></li>`);
      content.push(`<h3 id="${id}">${escape(title)}</h3>`);
    } else if (line.startsWith("## ")) {
      content.push(`<h2>${escape(line.slice(3))}</h2>`);
    } else if (line && !line.startsWith("# ")) {
      content.push(`<p>${escape(line)}</p>`);
    }
  }
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Cleanser API reference</title>",
    "<style>body{font:16px system-ui;max-width:70rem;margin:2rem auto;padding:0 1rem}pre{overflow:auto;background:#eee;padding:1rem}nav ul{columns:2}a{color:#24579a}</style>",
    "</head>",
    "<body>",
    "<h1>Cleanser API reference</h1>",
    '<nav aria-label="API index"><ul>' + links.join("") + "</ul></nav>",
    "<main>",
    content.join("\n"),
    "</main>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
