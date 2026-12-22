import test from "node:test";
import assert from "node:assert/strict";
import { inspectLanguage } from "../src/polyglot.js";

const cases = {
  py: 'def missing():\n    pass\n\ndef documented():\n    """Describe."""\n    pass\n\ndef _hidden():\n    pass\n',
  rs: "pub fn missing() {}\n/// Describe.\npub fn documented() {}\nfn hidden() {}\n",
  go: "package demo\nfunc Missing() {}\n// Documented describes.\nfunc Documented() {}\nfunc hidden() {}\n",
  java: "public class Missing {}\n/** Describe. */\npublic class Documented {}\nclass Hidden {}\n",
  cs: "public class Missing {}\n/// <summary>Describe.</summary>\npublic class Documented {}\nclass Hidden {}\n",
  c: "int missing(void) { return 1; }\n/** Describe. */\nint documented(void) { return 1; }\nstatic int hidden(void) { return 1; }\n",
  cpp: "int missing() { return 1; }\n/** Describe. */\nint documented() { return 1; }\nstatic int hidden() { return 1; }\n",
  php: "<?php\nfunction missing() {}\n/** Describe. */\nfunction documented() {}\n",
  rb: "class Missing\nend\n# Describe.\nclass Documented\nend\n",
  swift:
    "public func missing() {}\n/// Describe.\npublic func documented() {}\n",
  kt: "fun missing() {}\n/** Describe. */\nfun documented() {}\nprivate fun hidden() {}\n",
  dart: "void missing() {}\n/// Describe.\nvoid documented() {}\n",
  lua: "function missing() end\n--- Describe.\nfunction documented() end\nlocal function hidden() end\n",
};

test("supported languages check public declarations and honor documentation conventions", async () => {
  for (const [extension, source] of Object.entries(cases)) {
    const result = await inspectLanguage(source, "api." + extension);
    const docs = result.findings.filter(
      (f) =>
        f.ruleId.startsWith("missing-") && f.ruleId.endsWith("documentation"),
    );
    assert.equal(
      docs.length,
      1,
      extension + ": " + JSON.stringify(result.findings),
    );
    assert.match(docs[0].message, /missing|Missing/, extension);
    assert.ok(docs[0].line > 0 && docs[0].column > 0);
  }
});

test("C and C++ headers check function prototypes but exclude function pointers", async () => {
  const result = await inspectLanguage(
    "int public_api(int x);\nstatic int helper(int x);\nint (*callback)(int);\n",
    "api.c",
  );
  assert.deepEqual(
    result.findings
      .filter((f) => f.ruleId === "missing-function-documentation")
      .map((f) => f.line),
    [1],
  );
});
