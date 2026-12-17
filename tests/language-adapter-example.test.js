import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatWithLanguageAdapter } from "cleanser/language-adapters";
import {
  teamConfigAdapter,
  teamConfigRegistry,
} from "../examples/language-adapter/team-config.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the example language adapter formats text only after semantic verification", async () => {
  const filePath = "config/team.kv";
  const source = [
    "# Team settings",
    "name= team-samurai",
    "retries   =   3",
  ].join("\n");
  const original = source;

  assert.equal(teamConfigRegistry.resolve("config/TEAM.KV"), teamConfigAdapter);
  assert.equal(teamConfigRegistry.resolve("config/team.js"), undefined);

  const formatted = await formatWithLanguageAdapter(
    teamConfigAdapter,
    source,
    filePath,
  );

  assert.equal(
    formatted,
    [
      "# Team settings",
      "name = team-samurai",
      "retries = 3",
      "",
    ].join("\n"),
  );
  assert.equal(teamConfigAdapter.verify(source, formatted, { filePath }), true);
  assert.equal(
    teamConfigAdapter.verify(
      source,
      formatted.replace("retries = 3", "retries = 4"),
      { filePath },
    ),
    false,
  );
  assert.equal(source, original);
});

test("the language-adapter example runner prints normalized configuration", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(root, "examples", "language-adapter", "run.mjs")],
    { cwd: root, encoding: "utf8" },
  );

  assert.equal(
    output,
    [
      "# Team settings",
      "name = team-samurai",
      "retries = 3",
      "",
    ].join("\n"),
  );
});
