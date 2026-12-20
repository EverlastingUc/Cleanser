import path from "node:path";
import sax from "sax";

export const DATA_MAX_BYTES = 2 * 1024 * 1024;
const MAX_XML_DEPTH = 256;
const MAX_DIAGNOSTICS = 100;

function offsets(source) {
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
}

function finding(source, filePath, ruleId, message, start, end) {
  start = Math.max(0, Math.min(source.length, start));
  end = Math.max(start, Math.min(source.length, end));
  const lines = offsets(source.slice(0, start));
  const line = lines.length;
  return {
    filePath,
    ruleId,
    severity: ruleId === "analysis-limit" ? "warning" : "error",
    message,
    start,
    end,
    line,
    column: start - lines[line - 1] + 1,
  };
}

function positionOffset(source, starts, position) {
  const line = Math.max(0, Math.min(starts.length - 1, position?.line ?? 0));
  // Tombi columns count Unicode code points. Editor offsets are UTF-16.
  const text = source
    .slice(starts[line], starts[line + 1] ?? source.length)
    .replace(/\r?\n$|\r$/u, "");
  const column = Math.max(0, position?.column ?? 0);
  let offset = starts[line];
  let count = 0;
  for (const character of text) {
    if (count++ >= column) break;
    offset += character.length;
  }
  return offset;
}

async function inspectToml(source, filePath) {
  // Disable discovery and schema resolution. No project or remote configuration is read.
  const { lint } = await import("tombit");
  const result = await lint(source, filePath, {
    config: false,
    overrideConfig: { schema: { enabled: false } },
  });
  const starts = offsets(source);
  return result.diagnostics
    .filter((item) => item.level === "error")
    .slice(0, MAX_DIAGNOSTICS)
    .map((item) => {
      const start = positionOffset(source, starts, item.range.start);
      const end = positionOffset(source, starts, item.range.end);
      return finding(
        source,
        filePath,
        item.code === "duplicate-key" ? "toml-duplicate-key" : "syntax-error",
        `TOML: ${item.message}`,
        start,
        Math.max(start + 1, end),
      );
    });
}

function inspectXml(source, filePath, events) {
  const parser = sax.parser(true, {
    xmlns: true,
    strictEntities: true,
    position: true,
  });
  let depth = 0;
  let roots = 0;
  let declared = false;
  let attributes = new Set();
  let issue;
  const fail = (message) => {
    issue = message;
    throw new Error(message);
  };
  parser.ondoctype = () =>
    fail("DOCTYPE declarations and external entities are unsupported.");
  parser.onopentagstart = () => {
    attributes = new Set();
  };
  // XML 1.0 NCName characters, excluding the namespace separator.
  const ncName =
    /^[A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}][A-Z_a-z0-9.\-\u00B7\u0300-\u036F\u203F-\u2040\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}]*$/u;
  const validateName = (name) => {
    const parts = name.split(":");
    if (parts.length > 2 || parts.some((part) => !ncName.test(part))) {
      fail(`Invalid qualified name "${name}".`);
    }
  };
  parser.onattribute = (attribute) => {
    validateName(attribute.name);
    const xmlUri = "http://www.w3.org/XML/1998/namespace";
    const xmlnsUri = "http://www.w3.org/2000/xmlns/";
    if (
      (attribute.name === "xmlns" || attribute.name.startsWith("xmlns:")) &&
      (attribute.value === xmlnsUri ||
        (attribute.value === xmlUri && attribute.name !== "xmlns:xml") ||
        (attribute.name === "xmlns:xml" && attribute.value !== xmlUri))
    ) {
      fail("Invalid reserved XML namespace binding.");
    }
    if (attribute.name.startsWith("xmlns:") && !attribute.value) {
      fail("An XML namespace prefix cannot be undeclared.");
    }
    const key = attribute.name;
    if (attributes.has(key)) fail(`Duplicate attribute "${key}".`);
    attributes.add(key);
  };
  parser.onopentag = (tag) => {
    validateName(tag.name);
    if (depth === 0 && ++roots > 1)
      fail("An XML document must have exactly one root element.");
    events?.push([
      "open",
      tag.name,
      Object.values(tag.attributes)
        .map((a) => [a.name, a.value])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]);
    if (++depth > MAX_XML_DEPTH)
      fail(`XML nesting exceeds ${MAX_XML_DEPTH} elements.`);
    const expanded = new Set();
    for (const attribute of Object.values(tag.attributes)) {
      if (attribute.prefix === "xmlns" || attribute.name === "xmlns") continue;
      const key = JSON.stringify([attribute.uri, attribute.local]);
      if (expanded.has(key))
        fail(`Duplicate expanded attribute "${attribute.name}".`);
      expanded.add(key);
    }
  };
  parser.onclosetag = (name) => {
    events?.push(["close", name]);
    depth--;
  };
  parser.ontext = (value) => {
    if (depth > 0 && events) {
      if (events.at(-1)?.[0] === "text") events.at(-1)[1] += value;
      else events.push(["text", value]);
    }
  };
  parser.oncdata = (value) => {
    if (depth === 0) fail("CDATA is only allowed inside the root element.");
    events?.push(["cdata", value]);
  };
  parser.oncomment = (value) => {
    events?.push(["comment", value]);
  };
  parser.onprocessinginstruction = (value) => {
    if (value.name.toLowerCase() === "xml") {
      const declaration =
        /^(?:version\s*=\s*(?:"1\.0"|'1\.0'))(?:\s+encoding\s*=\s*(?:"[Uu][Tt][Ff]-8"|'[Uu][Tt][Ff]-8'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*$/;
      const atStart =
        /^\uFEFF?<\?xml\s/.test(source) || /^<\?xml\s/.test(source);
      if (
        declared ||
        value.name !== "xml" ||
        depth !== 0 ||
        roots !== 0 ||
        !atStart ||
        !declaration.test(value.body)
      ) {
        fail(
          "Invalid or unsupported XML declaration. Only XML 1.0 with UTF-8 encoding is supported.",
        );
      }
      declared = true;
      events?.push(["declaration", value.body.trim()]);
    } else events?.push(["pi", value.name, value.body]);
  };
  parser.onerror = (error) => {
    throw error;
  };
  const invalidEntity = (value) =>
    /&(?!(?:amp|lt|gt|apos|quot|#[0-9]+|#x[0-9a-fA-F]+);)/u.exec(value);
  try {
    // XML 1.0 excludes these characters even inside comments and CDATA.
    const invalid =
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDFFF]/u.exec(
        source,
      );
    if (invalid) {
      return [
        finding(
          source,
          filePath,
          "syntax-error",
          "XML: Invalid XML character.",
          invalid.index,
          invalid.index + 1,
        ),
      ];
    }
    // sax accepts raw '<' inside attribute values. Check markup outside comments,
    // CDATA and processing instructions before passing it to the parser.
    for (let i = 0; i < source.length;) {
      const open = source.indexOf("<", i);
      const textEnd = open < 0 ? source.length : open;
      const relativeForbidden = source.slice(i, textEnd).indexOf("]]>");
      const forbidden = relativeForbidden < 0 ? -1 : i + relativeForbidden;
      if (forbidden >= 0 && forbidden < textEnd) {
        return [
          finding(
            source,
            filePath,
            "syntax-error",
            "XML: ]]> is forbidden in text.",
            forbidden,
            forbidden + 3,
          ),
        ];
      }
      const badEntity = invalidEntity(source.slice(i, textEnd));
      if (badEntity) {
        const start = i + badEntity.index;
        return [
          finding(
            source,
            filePath,
            "syntax-error",
            "XML: Invalid or unsupported entity reference.",
            start,
            start + 1,
          ),
        ];
      }
      if (open < 0) break;
      const terminator = source.startsWith("<!--", open)
        ? "-->"
        : source.startsWith("<![CDATA[", open)
          ? "]]>"
          : source.startsWith("<?", open)
            ? "?>"
            : undefined;
      if (terminator) {
        const close = source.indexOf(terminator, open + 2);
        if (close < 0) break;
        i = close + terminator.length;
        continue;
      }
      let quote;
      let valueStart;
      i = open + 1;
      for (; i < source.length; i++) {
        const char = source[i];
        if (quote && char === "<") {
          return [
            finding(
              source,
              filePath,
              "syntax-error",
              "XML: Unescaped < in attribute value.",
              i,
              i + 1,
            ),
          ];
        }
        if (quote) {
          if (char === quote) {
            const badEntity = invalidEntity(source.slice(valueStart, i));
            if (badEntity) {
              const start = valueStart + badEntity.index;
              return [
                finding(
                  source,
                  filePath,
                  "syntax-error",
                  "XML: Invalid or unsupported entity reference.",
                  start,
                  start + 1,
                ),
              ];
            }
            quote = undefined;
          }
        } else if (char === '"' || char === "'") {
          quote = char;
          valueStart = i + 1;
        } else if (char === ">") {
          i++;
          break;
        }
      }
    }
    parser.write(source);
    if (roots !== 1)
      fail("An XML document must have exactly one root element.");
    parser.close();
    return [];
  } catch (error) {
    const start = Math.max(0, Math.min(source.length, parser.position - 1));
    const message = issue ?? String(error.message).split("\n")[0];
    return [
      finding(
        source,
        filePath,
        "syntax-error",
        `XML: ${message}`,
        start,
        start + 1,
      ),
    ];
  }
}

/** Read-only, offline validation for TOML, XML and SVG documents. */
export async function inspectData(source, filePath) {
  if (typeof source !== "string")
    throw new TypeError("Source must be a string.");
  const ext = path.extname(filePath).toLowerCase();
  if (![".toml", ".xml", ".svg"].includes(ext))
    throw new RangeError("Unsupported data format.");
  if (Buffer.byteLength(source, "utf8") > DATA_MAX_BYTES) {
    return [
      finding(
        source,
        filePath,
        "analysis-limit",
        "Data document exceeds the 2 MiB analysis limit.",
        0,
        1,
      ),
    ];
  }
  if (ext !== ".toml") return inspectXml(source, filePath);
  try {
    return await inspectToml(source, filePath);
  } catch (error) {
    return [
      finding(
        source,
        filePath,
        "analysis-limit",
        `TOML parser unavailable or failed: ${error.message}`,
        0,
        1,
      ),
    ];
  }
}

/** Compare XML content conservatively, including whitespace inside elements. */
export function compareXmlContent(before, after, filePath) {
  if (
    Buffer.byteLength(before, "utf8") > DATA_MAX_BYTES ||
    Buffer.byteLength(after, "utf8") > DATA_MAX_BYTES
  ) {
    return {
      equivalent: false,
      method: "xml-event-stream",
      difference: "XML exceeds the analysis limit.",
    };
  }
  const left = [];
  const right = [];
  const errors = [
    ...inspectXml(before, filePath, left),
    ...inspectXml(after, filePath, right),
  ];
  return {
    equivalent:
      errors.length === 0 && JSON.stringify(left) === JSON.stringify(right),
    method: "xml-event-stream",
    difference: errors.length
      ? errors[0].message
      : JSON.stringify(left) === JSON.stringify(right)
        ? undefined
        : "XML content differs.",
  };
}
