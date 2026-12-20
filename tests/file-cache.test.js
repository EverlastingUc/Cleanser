import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readCachedText } from "../src/file-cache.js";

test("cached text reads return current content after a file changes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-cache-"));
  const filePath = path.join(root, "sample.txt");
  try {
    await fs.writeFile(filePath, "one");
    assert.equal(await readCachedText(filePath), "one");
    await fs.writeFile(filePath, "two");
    assert.equal(await readCachedText(filePath), "two");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("cached text reads bypass caching for large files and reject directories", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-cache-"));
  const filePath = path.join(root, "large.txt");
  try {
    const source = "x".repeat(300 * 1024);
    await fs.writeFile(filePath, source);
    assert.equal((await readCachedText(filePath)).length, source.length);
    await assert.rejects(readCachedText(root), /regular, non-symbolic file/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("cached reads reject replaced symlinks and refresh same-size replacements", async (t) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-cache-replace-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "source.js");
  const replacement = path.join(root, "replacement.js");
  await fs.writeFile(file, "one");
  assert.equal(await readCachedText(file), "one");
  await fs.writeFile(replacement, "two");
  await fs.rename(replacement, file);
  assert.equal(await readCachedText(file), "two");
  await fs.rm(file);
  try {
    await fs.symlink(path.join(root, "target.js"), file);
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) return;
    throw error;
  }
  await assert.rejects(readCachedText(file), /regular, non-symbolic file/);
});

test("cached text rejects invalid UTF-8 without losing a valid BOM", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-encoding-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "source.js");
  await fs.writeFile(file, Buffer.from([0x61, 0xff, 0x62]));
  await assert.rejects(readCachedText(file), /not valid UTF-8/);
  await fs.writeFile(file, "\uFEFFconst value = 1;");
  assert.equal(await readCachedText(file), "\uFEFFconst value = 1;");
});
