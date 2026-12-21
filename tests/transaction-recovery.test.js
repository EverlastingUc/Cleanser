import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { cleanProject, writeAtomically } from "../src/cleaner.js";
import {
  applyProjectSafeFixes,
  previewProjectSafeFixes,
} from "../src/refactor.js";
import { loadConfig } from "../src/config.js";
import {
  JOURNAL_DIRECTORY,
  beginTransaction,
  readTransaction,
} from "../src/transaction-journal.js";
import {
  inspectTransaction,
  recoverTransaction,
} from "../src/transaction-recovery.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const cleanerUrl = new URL("../src/cleaner.js", import.meta.url).href;
const configUrl = new URL("../src/config.js", import.meta.url).href;

const MESSY = (name) => `const   ${name}  =  {a:1,b:2}\n`;
const NEAT = (name) => `const ${name} = { a: 1, b: 2 };\n`;

async function project(t, names = ["alpha", "beta"]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cl-journal-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  version: 1\n",
  );
  const files = [];
  for (const name of names) {
    const file = path.join(root, `${name}.js`);
    await fs.writeFile(file, MESSY(name));
    files.push(file);
  }
  return { root, files };
}

function items(files, names) {
  return files.map((filePath, index) => ({
    filePath,
    original: MESSY(names[index]),
    formatted: NEAT(names[index]),
    mode: 0o644,
  }));
}

async function interrupted(t) {
  const names = ["alpha", "beta"];
  const { root, files } = await project(t, names);
  await beginTransaction({ root, items: items(files, names) });
  await fs.writeFile(files[0], NEAT("alpha"));
  return { root, files };
}

test("a completed clean leaves no journal behind", async (t) => {
  const { root, files } = await project(t);
  await cleanProject({ root, config: await loadConfig(root) });
  assert.equal(await fs.readFile(files[0], "utf8"), NEAT("alpha"));
  await assert.rejects(fs.stat(path.join(root, JOURNAL_DIRECTORY)), {
    code: "ENOENT",
  });
});

test("inspect reports per-file state of an interrupted transaction", async (t) => {
  const { root } = await interrupted(t);
  const report = await inspectTransaction({ root });
  assert.equal(report.pending, true);
  assert.deepEqual(report.files, [
    { filePath: "alpha.js", state: "written" },
    { filePath: "beta.js", state: "untouched" },
  ]);
});

test("rollback restores written files and clears the journal", async (t) => {
  const { root, files } = await interrupted(t);
  const result = await recoverTransaction({
    root,
    direction: "rollback",
    confirmed: true,
  });
  assert.equal(result.recovered, true);
  assert.deepEqual(result.files, ["alpha.js"]);
  assert.equal(await fs.readFile(files[0], "utf8"), MESSY("alpha"));
  assert.equal(await fs.readFile(files[1], "utf8"), MESSY("beta"));
  assert.equal((await inspectTransaction({ root })).pending, false);
});

test("forward completes the remaining writes", async (t) => {
  const { root, files } = await interrupted(t);
  const result = await recoverTransaction({
    root,
    direction: "forward",
    confirmed: true,
  });
  assert.deepEqual(result.files, ["beta.js"]);
  assert.equal(await fs.readFile(files[0], "utf8"), NEAT("alpha"));
  assert.equal(await fs.readFile(files[1], "utf8"), NEAT("beta"));
  assert.equal((await inspectTransaction({ root })).pending, false);
});

test("recovery never overwrites newer edits and keeps the journal", async (t) => {
  const { root, files } = await interrupted(t);
  const newer = "// edited after the crash\nconst alpha = 42;\n";
  await fs.writeFile(files[0], newer);
  const result = await recoverTransaction({
    root,
    direction: "rollback",
    confirmed: true,
  });
  assert.equal(result.recovered, false);
  assert.deepEqual(result.conflicts, [
    { filePath: "alpha.js", state: "diverged" },
  ]);
  assert.equal(await fs.readFile(files[0], "utf8"), newer);
  assert.equal((await inspectTransaction({ root })).pending, true);

  const discarded = await recoverTransaction({
    root,
    discard: true,
    confirmed: true,
  });
  assert.equal(discarded.discarded, true);
  assert.equal(await fs.readFile(files[0], "utf8"), newer);
  assert.equal((await inspectTransaction({ root })).pending, false);
});

test("recovery is idempotent and refuses without confirmation", async (t) => {
  const { root } = await interrupted(t);
  await assert.rejects(
    recoverTransaction({ root, direction: "rollback" }),
    /confirm/,
  );
  await assert.rejects(
    recoverTransaction({ root, direction: "sideways", confirmed: true }),
    /rollback, forward or discard/,
  );
  await recoverTransaction({ root, direction: "rollback", confirmed: true });
  const again = await recoverTransaction({
    root,
    direction: "rollback",
    confirmed: true,
  });
  assert.equal(again.recovered, false);
});

test("a new write is refused while a transaction is unresolved", async (t) => {
  const { root, files } = await interrupted(t);
  await assert.rejects(
    cleanProject({ root, config: await loadConfig(root) }),
    /unfinished Cleanser transaction/i,
  );
  assert.equal(await fs.readFile(files[1], "utf8"), MESSY("beta"));
});

test("a journal without a manifest never started writing and is discarded", async (t) => {
  const { root, files } = await project(t);
  const directory = path.join(root, JOURNAL_DIRECTORY);
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "0.before"), "partial");
  assert.equal((await readTransaction(root)).incomplete, true);
  const result = await recoverTransaction({
    root,
    direction: "rollback",
    confirmed: true,
  });
  assert.equal(result.incomplete, true);
  assert.equal(await fs.readFile(files[0], "utf8"), MESSY("alpha"));
  assert.equal((await inspectTransaction({ root })).pending, false);
});

test("tampered or malformed journals are rejected, not trusted", async (t) => {
  const { root, files } = await interrupted(t);
  const directory = path.join(root, JOURNAL_DIRECTORY);
  await fs.writeFile(path.join(directory, "0.before"), "const evil = 1;\n");
  await assert.rejects(readTransaction(root), /checksum/);
  await assert.rejects(
    recoverTransaction({ root, direction: "rollback", confirmed: true }),
    /checksum/,
  );
  assert.equal(await fs.readFile(files[0], "utf8"), NEAT("alpha"));

  const manifestPath = path.join(directory, "transaction.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.entries[0].file = "../outside.js";
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(readTransaction(root), /invalid entry/);
});

test("a live process holding the lock blocks recovery", async (t) => {
  const { root } = await interrupted(t);
  await fs.writeFile(
    path.join(root, ".cleanser.lock"),
    JSON.stringify({ pid: process.pid, host: os.hostname(), token: "x" }),
  );
  await assert.rejects(
    recoverTransaction({ root, direction: "rollback", confirmed: true }),
    /still holds/,
  );
  await fs.writeFile(
    path.join(root, ".cleanser.lock"),
    JSON.stringify({ pid: 2 ** 22 - 3, host: "another-machine", token: "x" }),
  );
  await assert.rejects(
    recoverTransaction({ root, direction: "rollback", confirmed: true }),
    /Cannot tell/,
  );
});

test("a real process crash between writes is recoverable via the CLI", async (t) => {
  const names = ["one", "two", "three"];
  const { root, files } = await project(t, names);
  const script = `
    import fs from "node:fs/promises";
    import { cleanProject } from ${JSON.stringify(cleanerUrl)};
    import { loadConfig } from ${JSON.stringify(configUrl)};
    const rename = fs.rename;
    let replacements = 0;
    fs.rename = async (from, ...rest) => {
      if (String(from).includes(".cleanser-tmp-") && ++replacements === 2) {
        // Pause before the second replacement until the parent stops us.
        process.channel.ref();
        process.send("before-second-rename");
        return new Promise(() => {});
      }
      return rename(from, ...rest);
    };
    await cleanProject({ root: ${JSON.stringify(root)}, config: await loadConfig(${JSON.stringify(root)}) });
  `;
  // On Windows a self-terminated process can report an ordinary exit code.
  // Have the parent request termination only at the known crash point.
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    timeout: 60_000,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  let stoppedAtCheckpoint = false;
  child.once("message", (message) => {
    if (message === "before-second-rename")
      stoppedAtCheckpoint = child.kill("SIGKILL");
  });
  const [code, signal] = await once(child, "close");
  assert.ok(
    stoppedAtCheckpoint,
    `Child exited early (${code}, ${signal}): ${stderr}`,
  );
  assert.equal(signal, "SIGKILL");

  const states = await Promise.all(
    files.map((file) => fs.readFile(file, "utf8")),
  );
  assert.equal(states.filter((text) => text.startsWith("const ")).length, 3);
  assert.equal(
    states.filter((text) => text === NEAT(text.split(" ")[1])).length,
    1,
  );
  await fs.stat(path.join(root, ".cleanser.lock"));

  const exec = (...args) =>
    run(process.execPath, [cli, ...args], { cwd: root });
  const status = JSON.parse((await exec("recover")).stdout);
  assert.equal(status.pending, true);
  assert.equal(status.lock.alive, false);
  assert.equal(
    status.files.filter((file) => file.state === "written").length,
    1,
  );
  assert.equal(
    status.files.filter((file) => file.state === "untouched").length,
    2,
  );

  const outcome = JSON.parse(
    (await exec("recover", "--rollback", "--yes")).stdout,
  );
  assert.equal(outcome.recovered, true);
  assert.equal(outcome.clearedLock, true);
  for (const [index, file] of files.entries()) {
    assert.equal(await fs.readFile(file, "utf8"), MESSY(names[index]));
  }
  const leftovers = (await fs.readdir(root)).filter((name) =>
    name.includes("cleanser-tmp"),
  );
  assert.deepEqual(leftovers, []);

  await cleanProject({ root, config: await loadConfig(root) });
  assert.equal(await fs.readFile(files[2], "utf8"), NEAT("three"));
});

test("a failed refactor whose rollback also fails stays recoverable", async (t) => {
  const { root } = await project(t, []);
  await fs.writeFile(
    path.join(root, ".cleanser.clns"),
    "cleanser:\n  rule_approvals:\n    object-shorthand: APPROVE\n",
  );
  const source = "const item = 1;\nexport const value = { item: item };\n";
  const files = ["a.ts", "b.ts"].map((name) => path.join(root, name));
  for (const file of files) await fs.writeFile(file, source);

  const settings = await loadConfig(root);
  const plan = await previewProjectSafeFixes({ root, config: settings });
  let calls = 0;
  await assert.rejects(
    applyProjectSafeFixes({
      root,
      config: settings,
      plan,
      confirmed: true,
      operations: {
        writeAtomically: (...args) => {
          if (++calls > 1) throw new Error("disk went away");
          return writeAtomically(...args);
        },
      },
    }),
    /Rollback could not restore/,
  );
  assert.notEqual(await fs.readFile(files[0], "utf8"), source);
  assert.equal(await fs.readFile(files[1], "utf8"), source);

  const report = await inspectTransaction({ root });
  assert.deepEqual(
    report.files.map((file) => file.state),
    ["written", "untouched"],
  );
  await recoverTransaction({ root, direction: "rollback", confirmed: true });
  for (const file of files)
    assert.equal(await fs.readFile(file, "utf8"), source);
});
