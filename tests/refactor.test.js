import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "../src/config.js";
import { writeAtomically as defaultWriteAtomically } from "../src/cleaner.js";
import {
  applyProjectSafeFixes,
  previewProjectSafeFixes,
} from "../src/refactor.js";

const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));

async function withProject(callback) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-refactor-"));
  try {
    await callback(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function createPreview(root) {
  const sources = new Map([
    ["a.ts", "const item = 1;\nexport const first = { item: item };"],
    ["b.ts", "const item = 2;\nexport const second = { item: item };"],
  ]);
  for (const [filePath, source] of sources) {
    await fs.writeFile(path.join(root, filePath), source);
  }

  const analyze = async ({ sourceOverrides }) =>
    [...sources].map(([filePath]) => {
      const source = sourceOverrides.get(
        path.normalize(path.resolve(root, filePath)),
      );
      const start = source.indexOf("item: item");
      return {
        filePath,
        ruleId: "object-shorthand",
        start,
        end: start + "item: item".length,
        severity: "warning",
      };
    });
  const plan = await previewProjectSafeFixes({
    root,
    config: DEFAULT_CONFIG,
    analyze,
  });
  return { sources, plan };
}

test("project refactoring preview simulates multiple files without writing", async () => {
  await withProject(async (root) => {
    const { sources, plan } = await createPreview(root);

    assert.equal(plan.summary.analyzedFiles, 2);
    assert.equal(plan.summary.filesWithFixes, 2);
    assert.equal(plan.summary.fixCount, 2);
    assert.deepEqual(
      plan.files.map((file) => file.filePath),
      ["a.ts", "b.ts"],
    );
    assert.match(plan.files[0].diff, /-export const first = \{ item: item \};/);
    assert.match(plan.files[0].diff, /\+export const first = \{ item \};/);
    for (const [filePath, source] of sources) {
      assert.equal(
        await fs.readFile(path.join(root, filePath), "utf8"),
        source,
      );
    }
    await assert.rejects(fs.access(path.join(root, ".cleanser.lock")));
    await assert.rejects(fs.access(path.join(root, ".cleanser-backups")));
  });
});

test("project refactoring requires confirmation and rejects stale snapshots", async () => {
  await withProject(async (root) => {
    const { plan } = await createPreview(root);
    await assert.rejects(
      applyProjectSafeFixes({
        root,
        config: DEFAULT_CONFIG,
        plan,
      }),
      /confirmed is explicitly true/,
    );

    await fs.writeFile(
      path.join(root, "b.ts"),
      "const item = 99;\nexport const second = { item: item };",
    );
    await assert.rejects(
      applyProjectSafeFixes({
        root,
        config: DEFAULT_CONFIG,
        plan,
        confirmed: true,
      }),
      /Refactoring plan is stale for "b.ts"/,
    );
    assert.equal(
      await fs.readFile(path.join(root, "a.ts"), "utf8"),
      "const item = 1;\nexport const first = { item: item };",
    );
    await assert.rejects(fs.access(path.join(root, ".cleanser-backups")));
  });
});

test("project refactoring applies all approved edits and preserves original backups", async () => {
  await withProject(async (root) => {
    const { sources, plan } = await createPreview(root);
    const result = await applyProjectSafeFixes({
      root,
      config: DEFAULT_CONFIG,
      plan,
      confirmed: true,
    });

    assert.deepEqual(result.appliedFiles, ["a.ts", "b.ts"]);
    assert.equal(result.fixCount, 2);
    for (const [filePath, source] of sources) {
      assert.equal(
        await fs.readFile(path.join(root, filePath), "utf8"),
        source.replace("item: item", "item"),
      );
      assert.equal(
        await fs.readFile(
          path.join(root, ".cleanser-backups", filePath),
          "utf8",
        ),
        source,
      );
    }
    await assert.rejects(fs.access(path.join(root, ".cleanser.lock")));
  });
});

test("project refactoring rolls back prior writes after an injected failure", async () => {
  await withProject(async (root) => {
    const { sources, plan } = await createPreview(root);
    let writeCount = 0;
    const result = await applyProjectSafeFixes({
      root,
      config: DEFAULT_CONFIG,
      plan,
      confirmed: true,
      operations: {
        async writeAtomically(filePath, content, mode) {
          writeCount++;
          if (writeCount === 2) throw new Error("injected write failure");
          await defaultWriteAtomically(filePath, content, mode);
        },
      },
    }).catch((error) => error);

    assert.match(result.message, /injected write failure/);
    assert.match(result.message, /Previously written files were restored/);
    assert.equal(writeCount, 3);
    for (const [filePath, source] of sources) {
      assert.equal(
        await fs.readFile(path.join(root, filePath), "utf8"),
        source,
      );
      assert.equal(
        await fs.readFile(
          path.join(root, ".cleanser-backups", filePath),
          "utf8",
        ),
        source,
      );
    }
    await assert.rejects(fs.access(path.join(root, ".cleanser.lock")));
  });
});

test("refactor CLI exposes read-only preview and explicit interactive apply", () => {
  const help = spawnSync(process.execPath, [cliPath, "refactor", "--help"], {
    encoding: "utf8",
  });

  assert.equal(help.status, 0);
  assert.match(help.stdout, /cleanser refactor \[--changed\] \[--apply\]/);
  assert.match(help.stdout, /type APPLY/);

  const invalid = spawnSync(
    process.execPath,
    [cliPath, "refactor", "--unexpected"],
    { encoding: "utf8" },
  );
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Unexpected argument/);
});

test("refactor reports a refused write and rolls back earlier replacements", async () => {
  await withProject(async (root) => {
    const { sources, plan } = await createPreview(root);
    let writes = 0;
    await assert.rejects(
      applyProjectSafeFixes({
        root,
        config: DEFAULT_CONFIG,
        plan,
        confirmed: true,
        operations: {
          writeAtomically: async (...args) => {
            if (++writes === 2) return false;
            return defaultWriteAtomically(...args);
          },
        },
      }),
      /replacement was refused/,
    );
    for (const [name, original] of sources)
      assert.equal(await fs.readFile(path.join(root, name), "utf8"), original);
  });
});
