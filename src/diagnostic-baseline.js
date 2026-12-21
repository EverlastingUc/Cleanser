import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const NAME = ".cleanser-baseline.json";

// Include location and message so a different finding is never silently hidden.
function fingerprint(finding) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        finding.filePath,
        finding.ruleId,
        finding.line,
        finding.column,
        finding.message,
      ]),
    )
    .digest("hex");
}

export async function readBaseline(root) {
  const file = path.join(root, NAME);
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024)
    throw new Error("Invalid Cleanser diagnostic baseline file.");
  const data = JSON.parse(await fs.readFile(file, "utf8"));
  if (
    data.version !== 1 ||
    !Array.isArray(data.fingerprints) ||
    data.fingerprints.some(
      (entry) => typeof entry !== "string" || !/^[a-f0-9]{64}$/.test(entry),
    )
  )
    throw new Error("Invalid Cleanser diagnostic baseline contents.");
  return data.fingerprints;
}

export async function createBaseline(root, findings) {
  const fingerprints = findings.map(fingerprint).sort();
  await fs.writeFile(
    path.join(root, NAME),
    JSON.stringify({ version: 1, fingerprints }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
  return fingerprints.length;
}

/** Consume matching occurrences, so additional duplicates remain visible. */
export function baselineFilter(fingerprints) {
  const counts = new Map();
  for (const key of fingerprints ?? [])
    counts.set(key, (counts.get(key) ?? 0) + 1);
  return (finding) => {
    const key = fingerprint(finding);
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  };
}
