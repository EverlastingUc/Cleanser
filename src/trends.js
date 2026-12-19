import fs from "node:fs/promises";
import path from "node:path";
import { reportCleanupScore } from "./score.js";
import { writeAtomically, withProjectWriteLock } from "./cleaner.js";

const fields = [
  "score",
  "formattingScore",
  "filesScanned",
  "filesNeedingFormatting",
  "skippedFiles",
  "findings",
  "errors",
  "warnings",
  "notes",
];
const cap = 200;
function validate(data) {
  if (
    data?.version !== 1 ||
    !Array.isArray(data.samples) ||
    data.samples.length > cap ||
    data.samples.some(
      (row) =>
        !row ||
        typeof row.time !== "string" ||
        !Number.isFinite(Date.parse(row.time)) ||
        Object.keys(row).length !== fields.length + 1 ||
        fields.some(
          (k) =>
            !Number.isFinite(row[k]) ||
            row[k] < 0 ||
            (["score", "formattingScore"].includes(k)
              ? row[k] > 100
              : !Number.isSafeInteger(row[k])),
        ),
    )
  )
    throw new Error("Invalid Cleanser trend history.");
  return data;
}
async function readHistory(dir, file) {
  try {
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error("Unsafe history directory.");
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 1024 * 1024)
      throw new Error("Unsafe history file.");
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}
export async function qualityTrends({
  root = process.cwd(),
  config,
  record = false,
} = {}) {
  root = path.resolve(root);
  const directory = path.join(root, ".cleanser-history");
  const file = path.join(directory, "quality-v1.json");
  async function run() {
    const original = await readHistory(directory, file);
    const history =
      original === undefined
        ? { version: 1, samples: [] }
        : validate(JSON.parse(original));
    const { summary } = await reportCleanupScore({ root, config });
    const { findingsBySeverity, ...scores } = summary;
    const current = {
      ...scores,
      errors: findingsBySeverity.error,
      warnings: findingsBySeverity.warning,
      notes: findingsBySeverity.info,
    };
    const previous = history.samples.at(-1);
    const delta = previous
      ? Object.fromEntries(
          fields.map((key) => [
            key,
            Number((current[key] - previous[key]).toFixed(2)),
          ]),
        )
      : null;
    if (record) {
      history.samples.push({ time: new Date().toISOString(), ...current });
      history.samples = history.samples.slice(-cap);
      validate(history);
      await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      const guard = async () => {
        if ((await readHistory(directory, file)) !== original)
          throw new Error("Trend history changed during analysis.");
        return true;
      };
      await guard();
      await writeAtomically(
        file,
        JSON.stringify(history, null, 2) + "\n",
        0o600,
        guard,
      );
    }
    return { current, delta, samples: history.samples };
  }
  return record ? withProjectWriteLock(root, run) : run();
}
