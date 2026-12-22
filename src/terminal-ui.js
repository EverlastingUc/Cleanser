import { emitKeypressEvents } from "node:readline";
import path from "node:path";
import { createUnifiedDiff } from "./cleaner.js";

// Source text and filenames are untrusted terminal input.
export function safeTerminalText(value) {
  return String(value).replace(
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,
    (character) =>
      "\\u" + character.codePointAt(0).toString(16).padStart(4, "0"),
  );
}

function fit(value, width) {
  // Reserve two columns for non-ASCII characters to avoid terminal wrapping.
  let result = "",
    columns = 0;
  for (const character of safeTerminalText(value)) {
    const size = character.codePointAt(0) > 127 ? 2 : 1;
    if (columns + size > width) break;
    result += character;
    columns += size;
  }
  return result;
}

export function renderReviewScreen(
  { filePath, risk, confidence, lines, offset, horizontal = 0, index, total },
  columns,
  rows,
) {
  if (columns < 20 || rows < 6)
    return (
      "\x1b[H\x1b[2J" +
      fit("Resize terminal to 20x6 or larger.", Math.max(1, columns - 1))
    );
  const width = Math.max(1, columns - 1);
  const height = Math.max(1, rows - 4);
  const visible = lines.slice(offset, offset + height);
  const color = (line) =>
    line.startsWith("+") && !line.startsWith("+++")
      ? "\x1b[32m"
      : line.startsWith("-") && !line.startsWith("---")
        ? "\x1b[31m"
        : "";
  const body = visible.map((line) => {
    const prefix = color(line);
    return (
      prefix +
      fit(
        Array.from(safeTerminalText(line)).slice(horizontal).join(""),
        width,
      ) +
      (prefix ? "\x1b[0m" : "")
    );
  });
  while (body.length < height) body.push("");
  const header = fit(
    `Cleanser review ${index}/${total}  |  ${filePath}`,
    width,
  );
  const details = fit(
    `Risk: ${risk}  Confidence: ${confidence}  Lines ${lines.length ? offset + 1 : 0}-${Math.min(lines.length, offset + height)} / ${lines.length}`,
    width,
  );
  const help = fit(
    "A approve  D decline  Q cancel  Arrows scroll  PgUp/PgDn",
    width,
  );
  // Cursor positioning avoids newline scrolling at the bottom of the screen.
  return (
    "\x1b[H\x1b[2J" +
    [header, details, ...body, help]
      .map((line, i) => `\x1b[${i + 1};1H${line}\x1b[0m`)
      .join("")
  );
}

export function createTerminalReview({
  input = process.stdin,
  output = process.stdout,
  root = process.cwd(),
} = {}) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function")
    throw new Error(
      "Terminal UI requires an interactive terminal. Use --interactive for line-based review.",
    );
  let active = false,
    closed = false,
    pending,
    state;
  const wasRaw = Boolean(input.isRaw);
  const wasFlowing = input.readableFlowing === true;
  const dimensions = () => ({
    columns: output.columns || 80,
    rows: output.rows || 24,
  });
  const redraw = () => {
    if (!state || !active) return;
    const { columns, rows } = dimensions();
    const height = Math.max(1, rows - 4);
    state.offset = Math.max(
      0,
      Math.min(state.offset, Math.max(0, state.lines.length - height)),
    );
    output.write(renderReviewScreen(state, columns, rows));
  };
  const onKey = (text, key = {}) => {
    if (!pending || !state) return;
    const name = (key.name ?? text ?? "").toLowerCase();
    if ((key.ctrl && name === "c") || name === "q" || name === "escape") {
      const { reject } = pending;
      pending = undefined;
      state = undefined;
      reject(new Error("Terminal review cancelled. No files were changed."));
    } else if (name === "a" || name === "d" || name === "n") {
      if (name === "a" && (dimensions().columns < 20 || dimensions().rows < 6))
        return;
      const { resolve } = pending;
      pending = undefined;
      state = undefined;
      resolve(name === "a");
    } else {
      const height = Math.max(1, dimensions().rows - 4);
      if (name === "left") state.horizontal = Math.max(0, state.horizontal - 8);
      else if (name === "right")
        state.horizontal = Math.min(100000, state.horizontal + 8);
      else if (name === "up") state.offset--;
      else if (name === "down") state.offset++;
      else if (name === "pageup") state.offset -= height;
      else if (name === "pagedown") state.offset += height;
      else if (name === "home") state.offset = 0;
      else if (name === "end") state.offset = state.lines.length;
      redraw();
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    if (pending) {
      pending.reject(
        new Error("Terminal review cancelled. No files were changed."),
      );
      pending = undefined;
    }
    state = undefined;
    if (active) {
      input.off("keypress", onKey);
      input.off("end", close);
      output.off("resize", redraw);
      input.setRawMode(wasRaw);
      if (!wasFlowing) input.pause();
      output.write("\x1b[0m\x1b[?25h\x1b[?1049l");
      active = false;
    }
  };
  return {
    async approveChange({
      filePath,
      original,
      formatted,
      risk,
      confidence,
      index = 1,
      total = 1,
    }) {
      if (closed || pending)
        throw new Error("Terminal review is closed or already active.");
      if (!active) {
        emitKeypressEvents(input);
        input.on("keypress", onKey);
        input.once("end", close);
        output.on("resize", redraw);
        active = true;
        try {
          input.setRawMode(true);
          input.resume();
          output.write("\x1b[?1049h\x1b[?25l");
        } catch (error) {
          close();
          throw error;
        }
      }
      const relative = path.relative(root, filePath).split(path.sep).join("/");
      state = {
        filePath: relative,
        risk,
        confidence,
        index,
        total,
        offset: 0,
        horizontal: 0,
        lines: createUnifiedDiff(relative, original, formatted).split("\n"),
      };
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        redraw();
      });
    },
    close,
  };
}
