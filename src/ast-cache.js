import { createHash } from "node:crypto";
import ts from "typescript";

// Only syntax consumers share these trees. TypeScript's binder mutates trees,
// so each type-checking program must continue to parse its own source files.
const entries = new Map();
let bytes = 0;
export function parseSyntax(filePath, source, kind) {
  const digest = createHash("sha256").update(source).digest("hex");
  const key = JSON.stringify([filePath, kind]);
  const previous = entries.get(key);
  if (previous) {
    entries.delete(key);
    if (previous.digest === digest && previous.tree.text === source) {
      entries.set(key, previous);
      return previous.tree;
    }
    bytes -= previous.bytes;
  }
  const tree = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const size = Buffer.byteLength(source);
  if (size <= 256 * 1024) {
    while (entries.size >= 64 || bytes + size > 2 * 1024 * 1024) {
      const oldest = entries.keys().next().value;
      bytes -= entries.get(oldest).bytes;
      entries.delete(oldest);
    }
    entries.set(key, { tree, digest, bytes: size });
    bytes += size;
  }
  return tree;
}
