import path from "node:path";
import ts from "typescript";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FINDINGS = 100;
export const componentExtensions = new Set([".svelte", ".astro"]);

function finding(source, filePath, ruleId, severity, message, start, end) {
  start = Math.max(0, Math.min(source.length, start ?? 0));
  end = Math.max(start, Math.min(source.length, end ?? start + 1));
  const preceding = source.slice(0, start).split(/\r\n|\r|\n/u);
  return {
    filePath,
    ruleId,
    severity,
    message,
    start,
    end,
    line: preceding.length,
    column: preceding.at(-1).length + 1,
  };
}

export async function inspectComponent(source, filePath) {
  const findings = [];
  const add = (rule, severity, message, start, end) => {
    if (findings.length < MAX_FINDINGS)
      findings.push(
        finding(source, filePath, rule, severity, message, start, end),
      );
  };
  if (Buffer.byteLength(source) > MAX_BYTES) {
    add(
      "analysis-limit",
      "warning",
      "Component exceeds the 2 MiB parser limit.",
      0,
      0,
    );
    return findings;
  }
  const extension = path.extname(filePath).toLowerCase();
  if (!componentExtensions.has(extension))
    throw new Error("Unsupported component: " + filePath);
  if (extension === ".svelte") {
    const { compile, parse } = await import("svelte/compiler");
    try {
      const compiled = compile(source, { filename: filePath, generate: false });
      for (const warning of compiled.warnings) {
        add(
          "component-compiler",
          "warning",
          `Svelte ${warning.code}: ${warning.message.split("\n")[0]}`,
          warning.start?.character,
          warning.end?.character,
        );
      }
      const stack = [parse(source, { modern: true }).fragment];
      while (stack.length && findings.length < MAX_FINDINGS) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (node.type === "HtmlTag")
          add(
            "component-raw-html",
            "warning",
            "Review {@html} input for trusted or sanitized HTML.",
            node.start,
            node.end,
          );
        for (const key of [
          "nodes",
          "fragment",
          "body",
          "fallback",
          "consequent",
          "alternate",
          "pending",
          "then",
          "catch",
        ]) {
          const child = node[key];
          if (Array.isArray(child)) stack.push(...child);
          else if (child && typeof child === "object") stack.push(child);
        }
      }
    } catch (error) {
      add(
        "component-compiler",
        "error",
        `Svelte ${error.code ?? "compiler"}: ${String(error.message).split("\n")[0]}`,
        error.start?.character,
        error.end?.character,
      );
    }
    return findings;
  }

  const { parse } = await import("@astrojs/compiler");
  // Astro reports UTF-8 byte offsets; editor and JavaScript offsets use UTF-16.
  const bytes = Buffer.from(source);
  const toOffset = (offset = 0) =>
    bytes
      .subarray(0, Math.max(0, Math.min(bytes.length, offset)))
      .toString("utf8").length;
  let result;
  try {
    result = await parse(source, { position: true });
  } catch (error) {
    add(
      "component-compiler",
      "error",
      "Astro parser: " + String(error.message).split("\n")[0],
      0,
    );
    return findings;
  }
  for (const diagnostic of result.diagnostics ?? []) {
    const location = diagnostic.location;
    add(
      "component-compiler",
      diagnostic.severity === 1 ? "error" : "warning",
      `Astro: ${diagnostic.text ?? diagnostic.message}`,
      toOffset(location?.offset),
      toOffset(location?.offset) + 1,
    );
  }
  const stack = [...(result.ast.children ?? [])];
  while (stack.length && findings.length < MAX_FINDINGS) {
    const node = stack.pop();
    if (node.type === "frontmatter") {
      // Astro's frontmatter is TypeScript. Parse without resolving imports or
      // executing project code, then map diagnostics to the original document.
      const start = toOffset(node.position?.start?.offset) + 3;
      const script = ts.createSourceFile(
        "frontmatter.ts",
        node.value,
        ts.ScriptTarget.Latest,
        true,
      );
      for (const diagnostic of script.parseDiagnostics.slice(0, MAX_FINDINGS)) {
        const offset = start + (diagnostic.start ?? 0);
        add(
          "component-compiler",
          "error",
          "Astro frontmatter: " +
            ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
          offset,
          offset + (diagnostic.length ?? 1),
        );
      }
    }
    if (node.type === "element" || node.type === "component") {
      const attrs = node.attributes ?? [];
      const hydration = attrs.filter((attr) =>
        /^client:(?:load|idle|visible|media|only)$/u.test(attr.name),
      );
      if (node.type === "element" && hydration.length) {
        const offset = toOffset(hydration[0].position?.start?.offset);
        add(
          "component-hydration",
          "warning",
          "Astro client directives require a framework component; review this HTML element.",
          offset,
        );
      } else if (hydration.length > 1) {
        const offset = toOffset(hydration[1].position?.start?.offset);
        add(
          "component-hydration",
          "warning",
          "Multiple Astro client directives occur on this component; choose one hydration strategy.",
          offset,
        );
      }
      for (const attr of attrs) {
        if (attr.name === "set:html") {
          const offset = toOffset(attr.position?.start?.offset);
          add(
            "component-raw-html",
            "warning",
            "Review set:html input for trusted or sanitized HTML.",
            offset,
          );
        }
      }
    }
    if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return findings;
}
