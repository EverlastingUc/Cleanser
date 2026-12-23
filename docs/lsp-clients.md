# Cleanser LSP client setup

Cleanser exposes a standard Language Server Protocol (LSP) process over standard input and output. These examples connect an editor to the same server; they do not require a Cleanser-specific editor plugin.

## Prerequisites

1. Install Node.js 20.11 or newer.
2. Install Cleanser in the project or keep a local Cleanser checkout available.
3. Run `cleanser init` from the workspace root so that `.cleanser.clns` or `.cleanser.json` exists.
4. Find the absolute paths to the Node.js executable and `src/cli.js` in the Cleanser installation.

Every client below launches the same command:

```sh
node /absolute/path/to/Cleanser/src/cli.js lsp
```

Use the absolute path to your own Cleanser checkout or installation. The LSP process uses stdio; do not add `--stdio`, redirect stdout, or start it as a background terminal command.

## JetBrains IDEs

Cleanser includes a native IntelliJ Platform plugin source project in
`editors/jetbrains`. It targets IntelliJ IDEA 2025.2 (build 252) with the LSP
module available. Other JetBrains products and versions require separate
compatibility verification.

Build with JDK 21 and Gradle 8.14.3:

```sh
gradle -p editors/jetbrains test buildPlugin
```

In IntelliJ IDEA, open **Settings → Plugins → Install Plugin from Disk** and
select the ZIP in `editors/jetbrains/build/distributions/`. Restart the IDE
if prompted. Install Cleanser and Node.js locally, then open **Settings →
Tools → Cleanser**. Enter absolute paths to the Node executable and
Cleanser's `src/cli.js`, enable Cleanser and apply. Reopen the project after
changing settings. The server starts for supported files in trusted
projects only. Settings are stored at application scope. No executable is
read from project configuration, and the plugin never downloads or installs
Node or Cleanser. Disable the plugin setting to stop future launches.

The plugin uses the shared Cleanser LSP server for diagnostics, formatting
and supported code actions. JetBrains may prefer its built-in formatter for
some file types. Configure the IDE's formatter selection to avoid competing
formatters. Check the IDE's Language Services widget and logs if startup fails.

The Connection Manager remains an alternative when the native plugin is not
installed. Do not configure both for the same file types.

JetBrains IDEs with the LSP Connection Manager can connect to Cleanser directly. In IntelliJ IDEA, the manager is bundled and enabled by default; in other JetBrains IDEs, install or enable the LSP Connection Manager plugin when it is available for that IDE.

1. Open **Settings → Languages & Frameworks → Language Servers**.
2. Add a server and choose **stdio** communication.
3. Set the name to `Cleanser`.
4. Set **Executable path** to the Node.js executable (for example, `node` or its absolute path).
5. Set **Arguments** to the absolute path to `Cleanser/src/cli.js` followed by `lsp`, for example: `"/workspace/Cleanser/src/cli.js" lsp`.
6. Add the file patterns you want Cleanser to handle, such as `*.js`, `*.jsx`, `*.ts`, `*.tsx`, `*.json`, `*.html`, `*.css`, `*.yaml`, and `*.md`.
7. Apply the settings and open a matching file inside a project containing a Cleanser configuration.

JetBrains starts the process in the project root. Its LSP formatter is used only for files that do not already have another formatter assigned by the IDE, so avoid enabling two competing formatters for the same file types. See the [JetBrains language server configuration guide](https://www.jetbrains.com/help/idea/language-servers.html).

## Neovim 0.11 and newer

Neovim 0.11+ provides `vim.lsp.config()` and `vim.lsp.enable()`. Add this to your Neovim Lua configuration and replace the example Cleanser path with the absolute path on your machine:

```lua
vim.lsp.config("cleanser", {
  cmd = {
    "node",
    vim.fn.expand("~/src/Cleanser/src/cli.js"),
    "lsp",
  },
  filetypes = {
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
  },
  root_markers = { ".cleanser.clns", ".cleanser.json" },
})

vim.lsp.enable("cleanser")
```

The root markers intentionally require a Cleanser configuration file. Run `cleanser init` in the project first; do not add `.git` as a fallback marker unless every repository root you open also has a Cleanser configuration. Neovim's [LSP documentation](https://neovim.io/doc/user/lsp/) describes the current configuration API.

## Sublime Text

1. Install the **LSP** package through Package Control.
2. Open **Preferences → Package Settings → LSP → Server Configurations**.
3. Add the following entry to `Packages/User/LanguageServers.sublime-settings`, replacing the example path:

```json
{
  "cleanser": {
    "enabled": true,
    "command": ["node", "/absolute/path/to/Cleanser/src/cli.js", "lsp"],
    "selector": "source.js | source.ts | source.json | source.css | text.html | source.yaml | text.html.markdown"
  }
}
```

The selector covers common JavaScript, TypeScript, JSON, CSS, HTML, YAML, and Markdown scopes. Extend it to match the syntax scopes supplied by the packages you use. The Sublime LSP [client configuration guide](https://lsp.sublimetext.io/guides/client_configuration/) documents the `command` and `selector` fields.

## Capabilities and limitations

- The server provides diagnostics for open JavaScript and TypeScript documents, TOML, XML, SVG and other supported analysis formats, including unsaved editor text. It returns versioned safe quick-fix edits where a rule supports them.
- Formatting is available for files included by the project's Cleanser configuration and supported formatter adapters. The exact file set is controlled by `.cleanser.clns` or `.cleanser.json`.
- See the [formatter and analysis matrix](formatter-support.md) for exact coverage.
- Analysis waits 250 ms after document changes but scans the workspace. An in-process analysis already in progress is cooperatively bounded; the LSP does not use the separate bounded-analysis worker, and files that do not yet exist on disk are not analyzed.
- The server does not write source files. The editor applies formatting edits and quick fixes returned by the server.

See [editor and Git integration](editor-and-git.md) for the LSP behavior and Git-hook safety details.

## Generate and install setup

```sh
cleanser editor setup jetbrains
cleanser editor setup neovim
cleanser editor setup sublime
cleanser editor install neovim --directory=/absolute/path/to/neovim/lua
cleanser editor install sublime --directory=/absolute/path/to/Packages/User
```

The generator uses the actual Node.js and Cleanser executable paths.
For JetBrains, copy the generated executable, arguments and file patterns into
the Connection Manager; its configuration format is managed by JetBrains.
For Neovim, load the installed `cleanser.lua` from your configuration using
`require("cleanser")`. For Sublime, if a settings file already exists, merge
the generated entry manually. Installation uses exclusive writes and refuses
to replace existing settings. The repository also includes installable client sources.

- **JetBrains** builds a plugin ZIP with `gradle -p editors/jetbrains test buildPlugin verifyPluginStructure`. Install it from disk in IntelliJ IDEA Ultimate 2025.2, then configure the Node and CLI paths under Tools → Cleanser. Enable it only for trusted projects.
- **Neovim** can load `editors/neovim` through a plugin manager or the runtime path. Call `require("cleanser").setup({ node = "/absolute/path/to/node", cli = "/absolute/path/to/src/cli.js" })` in your configuration. Neovim 0.11+ is required.
- **Sublime Text** users can copy `editors/sublime/LSP-cleanser` into the Packages directory after installing LSP. Set `cleanser_node` and `cleanser_cli` in LSP-cleanser Settings to absolute paths. Restart Sublime after installation.

Choose either the generated configuration or the corresponding client package
to avoid starting two servers. The source packages are not published to
marketplaces. The Neovim CI smoke test starts the real server; adapter
lifecycle tests use mocked editor APIs. Sublime GUI and broader JetBrains
product compatibility still require manual validation.

Configuration diagnostics include validated key spelling quick fixes for
open root configuration files. They are versioned editor edits; the server
does not directly write the configuration or apply unsaved settings to the
project.
