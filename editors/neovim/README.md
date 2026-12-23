# Cleanser for Neovim

Requires Neovim 0.11+, Node.js and a local Cleanser installation.
Add `editors/neovim` to Neovim's runtime path using your plugin manager,
then configure it in your init.lua:

```lua
require("cleanser").setup({
  node = "/absolute/path/to/node",
  cli = "/absolute/path/to/Cleanser/src/cli.js",
})
```

On Windows use forward slashes or escaped backslashes in Lua strings.
Run `cleanser init` in each project to create a root marker. The client
starts only for supported filetypes under a Cleanser configuration.
Optional `on_attach` and `capabilities` are passed to Neovim's LSP client.
Do not also enable the generated `cleanser.lua` configuration.
