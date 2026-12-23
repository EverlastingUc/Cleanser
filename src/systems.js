// Work only with parsed nodes. Never load project configuration or run a
// compiler in the editor, analyzer or on-save formatting path.
const languages = new Set([
  "c",
  "cpp",
  "rust",
  "go",
  "c_sharp",
  "kotlin",
  "python",
  "ruby",
  "swift",
  "dart",
]);
const braceLayout = new Set([
  "c",
  "cpp",
  "rust",
  "go",
  "c_sharp",
  "kotlin",
  "swift",
  "dart",
]);
const blocks = new Set([
  "compound_statement",
  "block",
  "field_declaration_list",
  "declaration_list",
  "enum_variant_list",
  "match_block",
  "function_body",
  "class_body",
]);
const operators = new Set([
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  ":=",
  "==",
  "!=",
  "<=",
  ">=",
  "&&",
  "||",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "&",
  "|",
  "^",
  "<<",
  ">>",
]);
const expressions = new Set([
  "binary_expression",
  "assignment_expression",
  "compound_assignment_expr",
  "init_declarator",
  "let_declaration",
  "var_spec",
  "const_spec",
  "short_var_declaration",
  "assignment_statement",
  "variable_declarator",
  "property_declaration",
  "additive_expression",
  "multiplicative_expression",
  "comparison_expression",
  "equality_expression",
  "initialized_variable_definition",
  "initialized_identifier",
  "additive_operator",
  "additive_expression",
  "multiplicative_expression",
]);
const primitives = {
  c: /^(?:char|short|int|long|float|double|unsigned|signed)$/,
  cpp: /^(?:char|short|int|long|float|double|unsigned|signed)$/,
  go: /^(?:u?int(?:8|16|32|64)?|uintptr|byte|rune|float(?:32|64)|complex(?:64|128)|bool|string)$/,
  rust: /^(?:[iu](?:8|16|32|64|128|size)|f32|f64|bool|char)$/,
};

function literalKind(node) {
  if (!node) return;
  if (["true", "false", "boolean_literal"].includes(node.type))
    return "boolean";
  if (
    [
      "integer_literal",
      "float_literal",
      "number_literal",
      "int_literal",
    ].includes(node.type)
  )
    return "number";
  if (
    [
      "string_literal",
      "raw_string_literal",
      "interpreted_string_literal",
    ].includes(node.type)
  )
    return "string";
  if (node.type === "char_literal") return "character";
}

function single(node) {
  if (node?.type === "expression_list")
    return node.namedChildCount === 1 ? node.namedChild(0) : undefined;
  return node;
}

function check(node, language, filePath) {
  let type, value;
  if (
    node.type === "init_declarator" &&
    node.parent.type === "declaration" &&
    node.childForFieldName("declarator")?.type === "identifier"
  ) {
    type = node.parent.childForFieldName("type");
    value = node.childForFieldName("value");
  } else if (
    ["let_declaration", "var_spec", "const_spec"].includes(node.type)
  ) {
    type = node.childForFieldName("type");
    value = single(node.childForFieldName("value"));
  } else if (["return_statement", "return_expression"].includes(node.type)) {
    value = single(node.namedChild(0));
    if (!literalKind(value)) return;
    let parent = node.parent;
    for (let depth = 0; parent && depth < 64; depth++, parent = parent.parent) {
      if (
        [
          "lambda_expression",
          "closure_expression",
          "func_literal",
          "async_block",
          "macro_invocation",
        ].includes(parent.type)
      )
        return;
      if (parent.type === "function_definition") {
        if (
          parent.childForFieldName("declarator")?.type !== "function_declarator"
        )
          return;
        type = parent.childForFieldName("type");
        break;
      }
      if (
        [
          "function_item",
          "function_declaration",
          "method_declaration",
        ].includes(parent.type)
      ) {
        type = parent.childForFieldName(
          language === "rust" ? "return_type" : "result",
        );
        break;
      }
    }
  }
  const kind = literalKind(value);
  if (!kind || !type || !primitives[language].test(type.text)) return;
  const expected =
    type.text === "bool"
      ? "boolean"
      : type.text === "string"
        ? "string"
        : language === "rust" && type.text === "char"
          ? "character"
          : "number";
  if (
    kind === expected ||
    (["c", "cpp"].includes(language) && kind !== "string")
  )
    return;
  return {
    filePath,
    ruleId: "incompatible-literal",
    severity: "warning",
    message: `Review ${kind} literal against declared type ${type.text}.`,
    start: value.startIndex,
    end: value.endIndex,
    line: value.startPosition.row + 1,
    column: value.startPosition.column + 1,
  };
}

export function systemsInspection(language, filePath, layout) {
  if (!languages.has(language)) return;
  const changes = new Map(),
    gaps = new Map();
  function delta(row, n) {
    changes.set(row, (changes.get(row) ?? 0) + n);
  }
  return {
    inspect(node, findings, protectedLines) {
      const issue = primitives[language] && check(node, language, filePath);
      if (issue) findings.push(issue);
      if (!layout) return;
      const first = node.startPosition.row,
        last = node.endPosition.row;
      if (
        braceLayout.has(language) &&
        blocks.has(node.type) &&
        last > first &&
        node.firstChild?.text === "{" &&
        node.lastChild?.text === "}"
      ) {
        delta(first + 1, 1);
        delta(last, -1);
        const previous = node.previousSibling;
        if (previous && previous.endPosition.row === first) {
          const edits = gaps.get(first) ?? [];
          edits.push([previous.endPosition.column, node.startPosition.column]);
          gaps.set(first, edits);
        }
      }
      if (
        [
          "token_tree",
          "attribute",
          "macro_rule",
          "attribute_item",
          "inner_attribute_item",
          "char_literal",
          "rune_literal",
        ].includes(node.type) ||
        (["c", "cpp"].includes(language) && node.type === "argument_list")
      ) {
        for (let row = first; row <= last; row++) protectedLines.add(row);
      }
      if (
        node.type === "," &&
        ["parameter_list", "parameters", "type_parameters"].includes(
          node.parent?.type,
        )
      ) {
        const next = node.nextSibling;
        if (
          next &&
          next.startPosition.row === first &&
          ![")", ">"].includes(next.type)
        ) {
          const edits = gaps.get(first) ?? [];
          edits.push([node.endPosition.column, next.startPosition.column]);
          gaps.set(first, edits);
        }
      }
      if (
        node.childCount ||
        !(
          operators.has(node.type) ||
          (node.type.endsWith("_operator") && operators.has(node.text))
        ) ||
        ![...expressions, "binary_operator", "binary", "assignment"].includes(
          node.parent?.type,
        )
      )
        return;
      const left = node.previousSibling,
        right = node.nextSibling;
      if (
        !left ||
        !right ||
        left.endPosition.row !== first ||
        right.startPosition.row !== first
      )
        return;
      const edits = gaps.get(first) ?? [];
      edits.push(
        [left.endPosition.column, node.startPosition.column],
        [node.endPosition.column, right.startPosition.column],
      );
      gaps.set(first, edits);
    },
    format(source, protectedLines, indent) {
      // Preserve source-location macros, token stringification, continuations
      // and directives whose effects can extend beyond their own line.
      if (
        /\\[ \t]*\r?\n|\?\?\/|__builtin_COLUMN|\bcolumn\s*!|^\s*#\s*(?:define|line|if|elif|else|endif)\b/m.test(
          source,
        )
      )
        return source;
      if (!Number.isInteger(indent) || indent < 1 || indent > 8)
        throw new Error("Invalid systems indentation.");
      let depth = 0;
      let remaining = 2 * 1024 * 1024 - Buffer.byteLength(source);
      return source
        .split("\n")
        .map((line, row) => {
          depth += changes.get(row) ?? 0;
          if (
            protectedLines.has(row) ||
            !line.trim() ||
            depth < 0 ||
            depth > 128
          )
            return line;
          const initialLength = line.length;
          const edits = gaps.get(row);
          if (edits) {
            const parts = [];
            let offset = 0;
            for (const [start, end] of edits) {
              if (start < offset || !/^[ \t]*$/.test(line.slice(start, end)))
                continue;
              parts.push(line.slice(offset, start), " ");
              offset = end;
            }
            line = parts.join("") + line.slice(offset);
          }
          line =
            braceLayout.has(language) && (depth || /^\s*\}/.test(line))
              ? line.replace(/^[ \t]*/, " ".repeat(depth * indent))
              : line;
          remaining -= line.length - initialLength;
          if (remaining < 0)
            throw new Error("Formatted source exceeds the parser limit.");
          return line;
        })
        .join("\n");
    },
  };
}
