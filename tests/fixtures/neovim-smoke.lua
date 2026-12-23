local function run()
  local root = vim.fn.tempname()
  vim.fn.mkdir(root, "p")
  local repo = vim.fn.getcwd()
  local node = vim.fn.exepath("node")
  assert(node ~= "", "Node is required")
  local cli = repo .. "/src/cli.js"
  vim.opt.runtimepath:prepend(repo .. "/editors/neovim")
  local init = vim.system({ node, cli, "init" }, { cwd = root, text = true }):wait()
  assert(init.code == 0, init.stderr)
  local file = root .. "/example.js"
  vim.fn.writefile({ "const value={a:1};" }, file)
  require("cleanser").setup({ node = node, cli = cli })
  vim.cmd.edit(vim.fn.fnameescape(file))
  vim.bo.filetype = "javascript"
  local client
  assert(vim.wait(30000, function()
    client = vim.lsp.get_clients({ name = "cleanser", bufnr = 0 })[1]
    return client and client.initialized
  end, 100), "Cleanser did not initialize")
  local response = client:request_sync("textDocument/formatting", {
    textDocument = { uri = vim.uri_from_bufnr(0) },
    options = { tabSize = 2, insertSpaces = true },
  }, 30000, 0)
  assert(response and not response.err and type(response.result) == "table",
    "Formatting request failed")
  client:stop()
  vim.fn.delete(root, "rf")
end
local ok, err = xpcall(run, debug.traceback)
if not ok then
  io.stderr:write(err .. "\n")
  vim.cmd("cquit 1")
else
  vim.cmd("qa!")
end
