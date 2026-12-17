import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

test("language-adapter guide documents mandatory semantic verification", async () => {
  const guide = await fs.readFile(
    path.join(root, "docs", "language-adapters.md"),
    "utf8",
  );

  assert.match(guide, /## Adapter contract/);
  assert.match(guide, /## Semantic verification is mandatory/);
  assert.match(guide, /must return exactly `true`/);
  assert.match(guide, /does not write the file/);
  assert.match(guide, /not sandboxed/);
  assert.match(guide, /automatically discover/);
  assert.match(guide, /examples\/language-adapter\/run\.mjs/);
});
