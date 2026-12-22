import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  createTerminalReview,
  renderReviewScreen,
  safeTerminalText,
} from "../src/terminal-ui.js";

function terminal() {
  const input = new EventEmitter(),
    output = new EventEmitter();
  Object.assign(input, {
    isTTY: true,
    isRaw: false,
    isPaused: () => true,
    setRawMode(value) {
      this.isRaw = value;
    },
    resume() {},
    pause() {},
  });
  Object.assign(output, {
    isTTY: true,
    columns: 80,
    rows: 10,
    text: "",
    write(value) {
      this.text += value;
    },
  });
  return { input, output };
}
const change = {
  filePath: "/project/a.js",
  original: "let x=1;\n",
  formatted: "let x = 1;\n",
  risk: "low",
  confidence: "high",
};

test("screen escapes untrusted control characters and bounds lines", () => {
  assert.equal(safeTerminalText("\x1b[2J"), "\\u001b[2J");
  const screen = renderReviewScreen(
    {
      filePath: "a\x1b[2J",
      risk: "low",
      confidence: "high",
      lines: ["+hello\x1b[31m"],
      offset: 0,
      index: 1,
      total: 2,
    },
    40,
    8,
  );
  assert.ok(screen.includes("\\u001b"));
  assert.ok(screen.includes("\x1b[32m"));
});

test("review supports scrolling, approval, decline and terminal restoration", async () => {
  const { input, output } = terminal();
  const review = createTerminalReview({ input, output, root: "/project" });
  const first = review.approveChange({ ...change, index: 1, total: 2 });
  assert.equal(input.isRaw, true);
  input.emit("keypress", "", { name: "pagedown" });
  output.columns = 60;
  output.emit("resize");
  input.emit("keypress", "a", { name: "a" });
  assert.equal(await first, true);
  const second = review.approveChange(change);
  input.emit("keypress", "d", { name: "d" });
  assert.equal(await second, false);
  review.close();
  review.close();
  assert.equal(input.isRaw, false);
  assert.ok(output.text.includes("\x1b[?1049l"));
});

test("cancel rejects the whole review and non-TTY is rejected", async () => {
  const { input, output } = terminal();
  const review = createTerminalReview({ input, output });
  const result = review.approveChange(change);
  input.emit("keypress", "q", { name: "q" });
  await assert.rejects(result, /cancelled/);
  review.close();
  assert.equal(input.isRaw, false);
  input.isTTY = false;
  assert.throws(
    () => createTerminalReview({ input, output }),
    /interactive terminal/,
  );
});

test("closing an active review rejects pending input", async () => {
  const { input, output } = terminal();
  const review = createTerminalReview({ input, output });
  const result = review.approveChange(change);
  review.close();
  await assert.rejects(result, /cancelled/);
});

test("CLI rejects incompatible and non-terminal review modes without writes", async (t) => {
  const { default: fs } = await import("node:fs/promises");
  const { default: os } = await import("node:os");
  const { default: path } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cleanser-tui-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      encoding: "utf8",
    });
  assert.equal(run("init").status, 0);
  await fs.writeFile(path.join(root, "a.js"), "const x=1;\n");
  const nonTty = run("clean", "--tui");
  assert.notEqual(nonTty.status, 0);
  assert.match(nonTty.stderr, /interactive terminal/);
  const conflict = run("clean", "--tui", "--interactive");
  assert.notEqual(conflict.status, 0);
  assert.equal(
    await fs.readFile(path.join(root, "a.js"), "utf8"),
    "const x=1;\n",
  );
});
