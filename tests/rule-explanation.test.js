import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG } from "../src/config.js";
import { explainRule } from "../src/rule-explanation.js";

test("rule explanations resolve file overrides and retain the shared description", () => {
  const config = {
    ...DEFAULT_CONFIG,
    overrides: [
      { files: ["src/**/*.js"], rules: { "unused-variable": "error" } },
    ],
  };
  const base = explainRule("unused-variable", config, "tests/app.js");
  const overridden = explainRule("unused-variable", config, "src/app.js");
  assert.equal(overridden.severity, "error");
  assert.equal(overridden.description, base.description);
  assert.notEqual(base.severity, overridden.severity);
  assert.equal(explainRule("not-a-rule", config), undefined);
  assert.ok(explainRule("unused-variable").description);
});
