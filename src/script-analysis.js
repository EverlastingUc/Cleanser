import path from "node:path";
import { withLanguageSyntaxTree } from "./polyglot.js";

export const scriptExtensions = new Set([
  ".sql",
  ".sh",
  ".bash",
  ".zsh",
  ".ksh",
  ".bats",
  ".ps1",
  ".psm1",
  ".psd1",
]);
const variants = { ".sh": 2, ".bash": 1, ".zsh": 16, ".ksh": 4, ".bats": 8 };

export async function inspectScript(source, filePath) {
  const findings = [];
  function add(ruleId, severity, message, start = 0, end = start + 1) {
    if (findings.length >= 100) return;
    start = Math.max(0, Math.min(source.length, start));
    end = Math.max(start, Math.min(source.length, end));
    const lines = source.slice(0, start).split(/\r\n|\r|\n/u);
    findings.push({
      filePath,
      ruleId,
      severity,
      message,
      start,
      end,
      line: lines.length,
      column: lines.at(-1).length + 1,
    });
  }
  if (Buffer.byteLength(source) > 2 * 1024 * 1024) {
    add("analysis-limit", "warning", "Script exceeds the 2 MiB parser limit.");
    return findings;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".sql") {
    if (!source.trim()) return findings;
    const sql = await import("node-sql-parser");
    try {
      const ast = new (sql.default ?? sql).Parser().astify(source, {
        database: "MySQL",
        parseOptions: { includeLocations: true },
      });
      for (const statement of Array.isArray(ast) ? ast : [ast]) {
        const location =
          statement.table?.[0]?.loc?.start?.offset ??
          statement.from?.[0]?.loc?.start?.offset ??
          0;
        if (["delete", "update"].includes(statement.type) && !statement.where)
          add(
            "sql-unbounded-write",
            "warning",
            "Review this SQL write without a WHERE clause.",
            location,
          );
        if (statement.type === "select" && Array.isArray(statement.columns)) {
          for (const column of statement.columns) {
            if (
              column.expr?.type === "column_ref" &&
              column.expr.column === "*"
            ) {
              const loc = column.loc ?? column.expr.loc;
              add(
                "sql-wildcard",
                "info",
                "Review SELECT wildcard when a stable column contract is required.",
                loc?.start?.offset ?? 0,
                loc?.end?.offset,
              );
            }
          }
        }
      }
    } catch (error) {
      const loc = error.location?.start;
      add(
        "syntax-error",
        "error",
        "SQL could not be parsed by the bundled MySQL grammar.",
        loc?.offset ?? 0,
      );
    }
    return findings;
  }
  if (Object.hasOwn(variants, ext)) {
    const { parsers } = await import("prettier-plugin-sh");
    try {
      await parsers.sh.parse(source, {
        filepath: filePath,
        variant: variants[ext],
      });
    } catch (error) {
      add(
        "syntax-error",
        "error",
        "Shell parser: " + String(error.message).split("\n")[0],
        error.Pos?.Offset ?? 0,
      );
      return findings;
    }
    // Inspect the shared Bash command syntax only when that grammar also
    // accepts the document. Dialect-specific syntax remains parser-only.
    {
      await withLanguageSyntaxTree(
        source,
        filePath,
        (root) => {
          const cursor = root.walk();
          try {
            do {
              const node = cursor.currentNode;
              if (node.type === "command") {
                const name = node.childForFieldName("name");
                if (name?.text === "eval")
                  add(
                    "dynamic-code-review",
                    "warning",
                    "Review shell eval and the origin of its input.",
                    name.startIndex,
                    name.endIndex,
                  );
              }
              if (cursor.gotoFirstChild()) continue;
              while (!cursor.gotoNextSibling())
                if (!cursor.gotoParent()) return;
            } while (findings.length < 100);
          } finally {
            cursor.delete();
          }
        },
        "bash",
      );
    }
    return findings;
  }
  const powershell = await import("prettier-plugin-powershell");
  try {
    const ast = await (
      powershell.default ?? powershell
    ).parsers.powershell.parse(source, {});
    const stack = [ast];
    while (stack.length && findings.length < 100) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (node.type === "Expression" && node.parts?.[0]?.role === "word") {
        const command = node.parts[0];
        if (/^(?:Invoke-Expression|iex)$/iu.test(command.value))
          add(
            "dynamic-code-review",
            "warning",
            "Review dynamic PowerShell execution and the origin of its input.",
            command.loc?.start,
            command.loc?.end,
          );
      }
      if (
        node.type === "Expression" &&
        node.parts?.[0]?.role === "keyword" &&
        /^(?:if|elseif|while)$/iu.test(node.parts[0].value) &&
        node.parts[1]?.type === "Parenthesis" &&
        node.parts[1].elements?.length === 1
      ) {
        const part = node.parts[1].elements[0].parts?.[0];
        if (
          part?.role === "variable" &&
          /^\$(?:true|false)$/iu.test(part.value)
        )
          add(
            "constant-condition",
            "info",
            "Review this literal PowerShell condition.",
            part.loc?.start,
            part.loc?.end,
          );
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) stack.push(...value);
        else if (value && typeof value === "object") stack.push(value);
      }
    }
  } catch (error) {
    add(
      "syntax-error",
      "error",
      "PowerShell parser: " + String(error.message).split("\n")[0],
    );
  }
  return findings;
}
