local M = {}

local function absolute(path)
  return type(path) == "string" and
    (path:match("^/") ~= nil or path:match("^%a:[/\\]") ~= nil or path:match("^\\\\") ~= nil)
end

local filetypes = {
  "javascript", "javascriptreact", "typescript", "typescriptreact", "json", "jsonc",
  "html", "css", "scss", "yaml", "markdown", "vue", "svelte", "astro", "toml",
  "xml", "svg", "python", "rust", "go", "java", "php", "cs", "c", "cpp",
  "ruby", "swift", "kotlin", "dart", "lua", "sql", "sh", "bash", "zsh", "ps1",
}

--- Configure Cleanser with absolute paths to the Node executable and CLI.
function M.setup(opts)
  opts = opts or {}
  assert(vim.fn.has("nvim-0.11") == 1, "Cleanser requires Neovim 0.11 or newer")
  assert(absolute(opts.node) and absolute(opts.cli), "Cleanser requires absolute node and cli paths")
  assert(vim.fn.executable(opts.node) == 1, "Cleanser Node executable was not found")
  assert(vim.fn.filereadable(opts.cli) == 1, "Cleanser CLI was not found")
  vim.lsp.config("cleanser", {
    cmd = { opts.node, opts.cli, "lsp" },
    filetypes = filetypes,
    root_markers = { ".cleanser.clns", ".cleanser.json" },
    on_attach = opts.on_attach,
    capabilities = opts.capabilities,
  })
  vim.lsp.enable("cleanser")
end

return M
