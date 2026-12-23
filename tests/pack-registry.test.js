import test from "node:test";
import assert from "node:assert/strict";
import { managePacks, validatePackBundle } from "../src/extensions.js";
import {
  registryOperation,
  registryUrl,
  validateRegistryIndex,
  fetchRegistryJson,
} from "../src/pack-registry.js";
import { EventEmitter } from "node:events";

const base = "https://registry.example.org/cleanser/index.json";
async function fixture() {
  const bundle = await managePacks(["export", "imports"]);
  const newer = { ...bundle, version: "2.0.0" };
  const { createHash } = await import("node:crypto");
  const { sha256: ignored, ...payload } = newer;
  newer.sha256 = createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex");
  const packs = [bundle, newer].map(
    ({ name, version, description, sha256 }) => ({
      name,
      version,
      description,
      sha256,
    }),
  );
  const calls = [];
  const getJson = async (url) => {
    calls.push(url);
    if (url === base) return { schemaVersion: 1, packs };
    if (url.endsWith("/1.0.0.json")) return bundle;
    if (url.endsWith("/2.0.0.json")) return newer;
    throw new Error("Unexpected URL");
  };
  return { bundle, newer, packs, calls, getJson };
}

test("registry discovery, pinned retrieval and explicit updates", async () => {
  const f = await fixture();
  const run = (...args) =>
    registryOperation(args, validatePackBundle, { getJson: f.getJson });
  assert.equal((await run("search", base, "imports")).length, 2);
  assert.equal(
    (await run("remote-show", base, "imports@1.0.0")).sha256,
    f.bundle.sha256,
  );
  const before = f.calls.length;
  assert.deepEqual(await run("update-check", base, "imports@1.0.0"), {
    name: "imports",
    current: "1.0.0",
    latest: "2.0.0",
    available: true,
  });
  assert.equal(f.calls.length, before + 1);
  assert.equal(
    (await run("update", base, "imports@1.0.0")).bundle.version,
    "2.0.0",
  );
  assert.equal((await run("update", base, "imports@2.0.0")).available, false);
  await assert.rejects(run("remote-show", base, "../escape@1.0.0"));
});

test("registry rejects unsafe URLs, duplicate entries and tampered bundles", async () => {
  for (const url of [
    "http://registry.example.org/index.json",
    "https://127.0.0.1/index.json",
    "https://user@registry.example.org/index.json",
    "https://registry.example.org/%2e%2e/index.json",
    "https://registry.example.org/index.json?x=1",
  ])
    assert.throws(() => registryUrl(url));
  const f = await fixture();
  assert.throws(() =>
    validateRegistryIndex({
      schemaVersion: 1,
      packs: [f.packs[0], f.packs[0]],
    }),
  );
  await assert.rejects(
    registryOperation(
      ["remote-show", base, "imports@1.0.0"],
      validatePackBundle,
      {
        getJson: async (url) =>
          url === base
            ? { schemaVersion: 1, packs: f.packs }
            : { ...f.bundle, description: "tampered" },
      },
    ),
    /integrity/,
  );
  await assert.rejects(
    registryOperation(
      ["remote-show", base, "imports@1.0.0"],
      validatePackBundle,
      {
        getJson: async (url) =>
          url === base
            ? {
                schemaVersion: 1,
                packs: [{ ...f.packs[0], sha256: "0".repeat(64) }],
              }
            : f.bundle,
      },
    ),
    /match index/,
  );
});

test("transport rejects redirects and oversized responses", async () => {
  for (const headers of [{}, { "content-length": "2000000" }]) {
    const request = (_url, _options, cb) => {
      const req = new EventEmitter();
      req.end = () =>
        cb({
          statusCode: Object.keys(headers).length ? 200 : 302,
          headers,
          destroy() {},
        });
      return req;
    };
    await assert.rejects(fetchRegistryJson(base, { request }), /rejected/);
  }
});

test("index generation validates local bundles and rejects duplicate versions", async (t) => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-index-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bundle = await managePacks(["export", "imports"]);
  await fs.writeFile(path.join(root, "bundle.json"), JSON.stringify(bundle));
  const index = await managePacks(["index", "bundle.json"], root);
  assert.equal(index.packs[0].sha256, bundle.sha256);
  await assert.rejects(
    managePacks(["index", "bundle.json", "bundle.json"], root),
    /Duplicate/,
  );
});
