import fs from "node:fs/promises";
import { format } from "prettier";
import { renderApiSite, renderApiReference } from "../src/api-reference.js";
import { renderCommandSite } from "../src/command-reference.js";

const html = await format(await renderApiSite(), { parser: "html" });
const markdown = await format(await renderApiReference(), {
  parser: "markdown",
});
const outputs = [
  [
    new URL("../docs/site/index.html", import.meta.url),
    await format(renderCommandSite(), { parser: "html" }),
  ],
  [new URL("../docs/api/index.html", import.meta.url), html],
  [new URL("../docs/api-reference.md", import.meta.url), markdown],
];
for (const [file, content] of outputs) {
  if (process.argv.includes("--check")) {
    if ((await fs.readFile(file, "utf8")) !== content) {
      console.error("Generated API reference is stale:", file.pathname);
      process.exitCode = 1;
    }
  } else {
    await fs.mkdir(new URL(".", file), { recursive: true });
    await fs.writeFile(file, content);
  }
}
