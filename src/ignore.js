import fs from "node:fs/promises";
import path from "node:path";

/** Read root-relative glob patterns. Negation is deliberately unsupported. */
export async function readIgnorePatterns(root) {
  const file = path.join(root, ".cleanserignore");
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536)
    throw new Error(
      ".cleanserignore must be a regular file smaller than 64 KiB.",
    );
  const source = await fs.readFile(file, "utf8");
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      if (
        line.startsWith("!") ||
        line.includes("\\") ||
        line.split("/").includes("..")
      )
        throw new Error("Unsupported .cleanserignore pattern: " + line);
      const normalized = line.replace(/^\//, "");
      if (!normalized) throw new Error("Empty .cleanserignore pattern.");
      return normalized.endsWith("/") ? normalized + "**" : normalized;
    });
}

/** Match a path or any parent directory against root-relative globs. */
export function isIgnored(relative, patterns, matchesPattern) {
  const parts = relative.split("/");
  return patterns.some((pattern) => {
    const glob = pattern.includes("/") ? pattern : "**/" + pattern;
    return parts.some((_, index) =>
      matchesPattern(parts.slice(0, index + 1).join("/"), glob),
    );
  });
}

/** Recognize standalone directives in actual JavaScript/TypeScript comments. */
export function ignoredLines(source, typescript, fileName) {
  if (!source.includes("cleanser-ignore-next-line")) return new Map();
  const file = typescript.createSourceFile(
    fileName,
    source,
    typescript.ScriptTarget.Latest,
    true,
  );
  const lines = new Map();
  const visit = (node) => {
    for (const range of typescript.getLeadingCommentRanges(source, node.pos) ??
      []) {
      const text = source.slice(range.pos, range.end);
      const match =
        /^\/\/\s*cleanser-ignore-next-line(?:\s+([\w-]+))?\s*$/.exec(text);
      if (!match) continue;
      const line = file.getLineAndCharacterOfPosition(range.end).line + 2;
      const rules = lines.get(line) ?? new Set();
      rules.add(match[1] ?? "*");
      lines.set(line, rules);
    }
    typescript.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}
