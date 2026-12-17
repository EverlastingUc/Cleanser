import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("LSP client guide documents JetBrains, Neovim, and Sublime setup", async () => {
  const guide = await fs.readFile(
    path.join(root, "docs", "lsp-clients.md"),
    "utf8",
  );

  assert.match(guide, /## JetBrains IDEs/);
  assert.match(guide, /## Neovim 0\.11 and newer/);
  assert.match(guide, /vim\.lsp\.config\("cleanser"/);
  assert.match(guide, /vim\.lsp\.enable\("cleanser"\)/);
  assert.match(guide, /## Sublime Text/);
  assert.match(guide, /LanguageServers\.sublime-settings/);
  assert.match(guide, /src\/cli\.js.*lsp/s);
  assert.match(guide, /\.cleanser\.clns/);
  assert.match(guide, /diagnostics for open JavaScript and TypeScript/);

  const sublimeBlock = guide.match(
    /\x60\x60\x60json\n([\s\S]*?)\n\x60\x60\x60/u,
  );
  assert.ok(sublimeBlock, "Sublime configuration JSON is present");
  const settings = JSON.parse(sublimeBlock[1]);
  assert.equal(settings.cleanser.enabled, true);
  assert.deepEqual(settings.cleanser.command.slice(0, 1), ["node"]);
  assert.equal(settings.cleanser.command.at(-1), "lsp");
  assert.match(settings.cleanser.selector, /source\.js/);
});
