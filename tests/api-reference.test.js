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
