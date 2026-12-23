import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (name) => fs.readFile(path.join(root, name), "utf8");

test("editor packages contain valid configuration", async () => {
  const lua = await read("editors/neovim/lua/cleanser/init.lua");
  createRequire(import.meta.url)("luaparse").parse(lua);
  const settings = JSON.parse(
    await read("editors/sublime/LSP-cleanser/LSP-cleanser.sublime-settings"),
  );
  assert.equal(settings.enabled, true);
  assert.deepEqual(settings.command, ["cleanser", "lsp"]);
  for (const scope of [
    "source.js",
    "source.sql",
    "source.powershell",
    "text.xml",
  ])
    assert.ok(settings.selector.includes(scope), scope);
});

for (const client of ["neovim", "sublime"]) {
  test(`${client} adapter launch and lifecycle`, (t) => {
    const python = ["python3", "python"].find(
      (command) => spawnSync(command, ["--version"]).status === 0,
    );
    if (!python) return t.skip("Python is unavailable");
    const result = spawnSync(
      python,
      ["tests/fixtures/editor-clients.py", client],
      {
        cwd: root,
        encoding: "utf8",
      },
    );
    if (result.status === 77)
      return t.skip("Lua shared library is unavailable");
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  });
}
