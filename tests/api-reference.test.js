import test from "node:test";
import assert from "node:assert/strict";
import { renderApiReference } from "../src/api-reference.js";
test("API reference includes both public declaration modules and is deterministic", async () => {
  const reference = await renderApiReference();
  assert.match(reference, /## Plugin API/);
  assert.match(reference, /### definePlugin/);
  assert.match(reference, /## Language adapters/);
  assert.match(reference, /### defineLanguageAdapter/);
  assert.equal(reference, await renderApiReference());
});

test("checked-in API reference matches the generated reference", async () => {
  const { readFile } = await import("node:fs/promises");
  const prettier = await import("prettier");
  const generated = await prettier.format(await renderApiReference(), {
    parser: "markdown",
  });
  const committed = await readFile(
    new URL("../docs/api-reference.md", import.meta.url),
    "utf8",
  );
  assert.equal(committed, generated);
});

test("offline API site includes escaped declarations and navigation", async () => {
  const { renderApiSite } = await import("../src/api-reference.js");
  const site = await renderApiSite();
  assert.match(site, /<!doctype html>/i);
  assert.match(site, /<nav aria-label="API index">/);
  assert.match(site, /defineLanguageAdapter/);
  assert.match(site, /&lt;/);
  assert.equal(site, await renderApiSite());
});
