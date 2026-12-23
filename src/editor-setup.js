import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
const types = [
  "javascript",
  "javascriptreact",
  "typescript",
  "typescriptreact",
  "json",
  "jsonc",
  "html",
  "css",
  "scss",
  "yaml",
  "markdown",
  "vue",
  "svelte",
  "astro",
  "toml",
  "xml",
  "python",
  "rust",
  "go",
  "java",
  "php",
  "cs",
  "c",
  "cpp",
  "ruby",
  "swift",
  "kotlin",
  "dart",
  "lua",
  "sql",
  "sh",
  "bash",
  "zsh",
  "ps1",
];
const patterns = [
  "*.js",
  "*.jsx",
  "*.ts",
  "*.tsx",
  "*.mjs",
  "*.cjs",
  "*.json",
  "*.html",
  "*.css",
  "*.scss",
  "*.yaml",
  "*.yml",
  "*.md",
  "*.vue",
  "*.svelte",
  "*.astro",
  "*.toml",
  "*.xml",
  "*.py",
  "*.rs",
  "*.go",
  "*.java",
  "*.php",
  "*.cs",
  "*.c",
  "*.cpp",
  "*.cc",
  "*.cxx",
  "*.hpp",
  "*.rb",
  "*.swift",
  "*.kt",
  "*.dart",
  "*.lua",
  "*.sql",
  "*.sh",
  "*.bash",
  "*.zsh",
  "*.ksh",
  "*.bats",
  "*.ps1",
  "*.psm1",
  "*.psd1",
  "*.mts",
  "*.cts",
  "*.jsonc",
  "*.svg",
];

function luaString(value) {
  // Lua accepts escaped backslashes and decimal control escapes; don't emit
  // executable syntax from paths provided by the environment.
  return (
    '"' +
    value
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"')
      .replace(
        /[\x00-\x1f\x7f]/g,
        (c) => "\\" + String(c.charCodeAt(0)).padStart(3, "0"),
      ) +
    '"'
  );
}
export function editorSetup(
  client,
  { node = process.execPath, entry = cli } = {},
) {
  if (!path.isAbsolute(node) || !path.isAbsolute(entry))
    throw new Error("Editor launch paths must be absolute.");
  const command = [node, entry, "lsp"];
  if (client === "neovim")
    return {
      client,
      filename: "cleanser.lua",
      content: [
        'vim.lsp.config("cleanser", {',
        "  cmd = { " + command.map(luaString).join(", ") + " },",
        "  filetypes = { " + types.map(luaString).join(", ") + " },",
        '  root_markers = { ".cleanser.clns", ".cleanser.json" },',
        "})",
        'vim.lsp.enable("cleanser")',
        "",
      ].join("\n"),
    };
  if (client === "sublime")
    return {
      client,
      filename: "LanguageServers.sublime-settings",
      content:
        JSON.stringify(
          {
            cleanser: {
              enabled: true,
              command,
              selector:
                "source.js | source.jsx | source.ts | source.tsx | source.json | source.css | source.scss | text.html | source.yaml | text.html.markdown | source.python | source.rust | source.go | source.java | source.php | source.ruby | source.swift | source.kotlin | source.dart | source.lua | source.sql | source.shell | source.powershell | source.c | source.c++ | source.cs | source.toml | text.xml",
            },
          },
          null,
          2,
        ) + "\n",
    };
  if (client === "jetbrains")
    return {
      client,
      filename: "cleanser-jetbrains.json",
      content:
        JSON.stringify(
          {
            name: "Cleanser",
            connection: "stdio",
            executable: node,
            arguments: [entry, "lsp"],
            filePatterns: patterns,
          },
          null,
          2,
        ) + "\n",
    };
  throw new Error("Expected editor setup jetbrains, neovim or sublime.");
}

/** Install a generated snippet exclusively in an explicitly chosen directory.
 * JetBrains requires applying its launch fields through the Connection Manager.
 */
export async function installEditorSetup(client, destination) {
  if (!["neovim", "sublime"].includes(client))
    throw new Error(
      "JetBrains launch settings must be applied in the Connection Manager.",
    );
  if (typeof destination !== "string" || !path.isAbsolute(destination))
    throw new Error("Choose an absolute editor configuration directory.");
  const stat = await fs.lstat(destination);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Editor destination must be a regular directory.");
  const setup = editorSetup(client);
  const file = path.join(destination, setup.filename);
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(setup.content);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(file, { force: true });
    throw error;
  } finally {
    await handle.close().catch(() => {});
  }
  return { client, file };
}
