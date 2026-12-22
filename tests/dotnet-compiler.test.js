import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findDotnetCompiler } from "../src/dotnet-compiler.js";

test("selects the latest installed stable SDK with a matching reference pack", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-dotnet-"));
  try {
    const sdk = path.join(root, "sdk");
    for (const version of [
      "8.0.100",
      "8.0.200",
      "9.0.100",
      "10.0.100-preview.1",
    ]) {
      const directory = path.join(sdk, version, "Roslyn", "bincore");
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, "csc.dll"), "");
    }
    for (const version of ["8.0.1", "8.0.10"]) {
      const ref = path.join(
        root,
        "packs",
        "Microsoft.NETCore.App.Ref",
        version,
        "ref",
        "net8.0",
      );
      await fs.mkdir(ref, { recursive: true });
      for (const name of [
        "System.Runtime.dll",
        "System.Console.dll",
        "README.txt",
      ])
        await fs.writeFile(path.join(ref, name), "");
    }
    const listing = ["8.0.100", "8.0.200", "9.0.100", "10.0.100-preview.1"]
      .map((version) => version + " [" + sdk + "]")
      .join("\n");
    const found = await findDotnetCompiler(listing);
    assert.ok(found.compiler.includes("8.0.200"));
    assert.equal(found.references.length, 2);
    assert.ok(found.references.every((file) => file.includes("8.0.10")));
    assert.equal(
      await findDotnetCompiler(listing, await fs.realpath(root)),
      undefined,
    );
    assert.equal(await findDotnetCompiler("invalid listing"), undefined);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
