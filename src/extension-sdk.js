import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  withProjectWriteLock,
  isSafeProjectFile,
  writeAtomically,
} from "./cleaner.js";
import { validateExtensionVersion } from "./plugin-api.js";

const directoryName = ".cleanser-extensions";
const validName = /^[a-z][a-z0-9-]{0,63}$/;
const sha = (content) => createHash("sha256").update(content).digest("hex");

async function directory(root, create = false) {
  const dir = path.join(root, directoryName);
  if (create)
    await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
  const stats = await fs.lstat(dir).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!stats) return undefined;
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw new Error("Unsafe extension directory.");
  return dir;
}

export async function scaffoldExtension(root, kind, name) {
  if (
    !["plugin", "adapter"].includes(kind) ||
    typeof name !== "string" ||
    !validName.test(name)
  )
    throw new Error(
      "Expected plugin or adapter and a lowercase extension name.",
    );
  const entry = name + ".mjs",
    file = name + ".cleanser-extension.json";
  const module =
    kind === "plugin"
      ? `export default {name:${JSON.stringify(name)},apiVersion:1,version:"1.0.0",rules:[{id:"review-marker",description:"Find REVIEW markers.",check(source){const start=source.indexOf("REVIEW");return start<0?[]:[{start,end:start+6,message:"Review this marker."}];}}]};\n`
      : `export default {id:${JSON.stringify(name)},apiVersion:1,version:"1.0.0",extensions:[".sample"],description:"Identity formatter starter; implement a language-aware formatter and verifier.",format(source){return source;},verify(before,after){return before===after;}};\n`;
  const manifest = {
    kind,
    apiVersion: 1,
    version: "1.0.0",
    entry,
    dependencies: [],
    dependencyVersions: {},
    sha256: sha(module),
  };
  return withProjectWriteLock(root, async () => {
    const dir = await directory(root, true);
    const created = [];
    try {
      for (const [name, source] of [
        [entry, module],
        [file, JSON.stringify(manifest, null, 2) + "\n"],
      ]) {
        const target = path.join(dir, name);
        const handle = await fs.open(target, "wx", 0o600);
        created.push(target);
        try {
          await handle.writeFile(source);
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
    } catch (error) {
      for (const target of created.reverse())
        await fs.rm(target, { force: true });
      throw error;
    }
    return {
      manifest: directoryName + "/" + file,
      entry: directoryName + "/" + entry,
    };
  });
}
export async function inspectExtension(root, file) {
  if (!(await isSafeProjectFile(root, file)) || !file.endsWith(".json"))
    throw new Error("Expected a regular extension manifest.");
  if ((await fs.stat(path.join(root, file))).size > 1024 * 1024)
    throw new Error("Extension manifest exceeds 1 MiB.");
  const manifest = JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
  validateExtensionVersion(manifest);
  if (
    !["plugin", "adapter"].includes(manifest.kind) ||
    typeof manifest.entry !== "string" ||
    !/^[a-z][a-z0-9-]*\.mjs$/.test(manifest.entry) ||
    typeof manifest.sha256 !== "string"
  )
    throw new Error("Invalid extension manifest.");
  const entry = path.posix.join(path.posix.dirname(file), manifest.entry);
  if (
    !(await isSafeProjectFile(root, entry)) ||
    (await fs.stat(path.join(root, entry))).size > 1024 * 1024
  )
    throw new Error("Unsafe extension entry.");
  return {
    file,
    kind: manifest.kind,
    apiVersion: manifest.apiVersion ?? 1,
    version: manifest.version ?? "1.0.0",
    entry,
    integrity:
      sha(await fs.readFile(path.join(root, entry))) === manifest.sha256,
  };
}
export async function listExtensions(root) {
  const dir = await directory(root);
  if (!dir) return [];
  const entries = (await fs.readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith(".cleanser-extension.json"))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (entries.length > 128)
    throw new Error("Extension manifest limit exceeded.");
  const result = [];
  for (const entry of entries) {
    const file = directoryName + "/" + entry.name;
    try {
      result.push(await inspectExtension(root, file));
    } catch (error) {
      result.push({ file, error: error.message });
    }
  }
  return result;
}

/** Refresh only the explicitly selected local manifest's entry digest, without importing code. */
export async function sealExtension(root, file) {
  return withProjectWriteLock(root, async () => {
    const details = await inspectExtension(root, file);
    const target = path.resolve(root, file),
      entry = path.resolve(root, details.entry);
    const original = await fs.readFile(target, "utf8"),
      source = await fs.readFile(entry);
    const manifest = JSON.parse(original);
    if (
      path.posix.join(path.posix.dirname(file), manifest.entry) !==
      details.entry
    )
      throw new Error("Extension manifest changed.");
    validateExtensionVersion(manifest);
    manifest.sha256 = sha(source);
    const changed = await writeAtomically(
      target,
      JSON.stringify(manifest, null, 2) + "\n",
      (await fs.stat(target)).mode,
      async () => {
        return (
          (await isSafeProjectFile(root, target)) &&
          (await isSafeProjectFile(root, entry)) &&
          (await fs.readFile(target, "utf8")) === original &&
          (await fs.readFile(entry)).equals(source)
        );
      },
    );
    if (!changed) throw new Error("Extension changed while sealing.");
    return { file, sha256: manifest.sha256 };
  });
}
