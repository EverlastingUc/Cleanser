// Advisory checks for explicit primitive annotations only. No type inference,
// coercion assumptions, or source rewrites are performed.
const types = {
  java: {
    boolean: "boolean",
    byte: "number",
    short: "number",
    int: "number",
    long: "number",
    float: "number",
    double: "number",
  },
  c_sharp: {
    bool: "boolean",
    byte: "number",
    short: "number",
    int: "number",
    long: "number",
    float: "number",
    double: "number",
    decimal: "number",
    string: "string",
  },
  kotlin: {
    Boolean: "boolean",
    Byte: "number",
    Short: "number",
    Int: "number",
    Long: "number",
    Float: "number",
    Double: "number",
    String: "string",
  },
  python: { bool: "boolean", int: "number", float: "number", str: "string" },
  php: { bool: "boolean", int: "number", float: "number", string: "string" },
  swift: {
    Bool: "boolean",
    Int: "number",
    Double: "number",
    Float: "number",
    String: "string",
  },
  dart: {
    bool: "boolean",
    int: "number",
    double: "number",
    num: "number",
    String: "string",
  },
};
export function reviewDynamicCall(node, language, filePath) {
  let name;
  if (language === "python" && node.type === "call")
    name = node.childForFieldName("function");
  if (
    language === "ruby" &&
    node.type === "call" &&
    !node.childForFieldName("receiver")
  )
    name = node.childForFieldName("method");
  if (language === "php" && node.type === "function_call_expression")
    name = node.childForFieldName("function");
  if (
    !name ||
    !["identifier", "name"].includes(name.type) ||
    !(language === "python" ? ["eval", "exec"] : ["eval"]).includes(name.text)
  )
    return;
  return {
    filePath,
    ruleId: "dynamic-code-review",
    severity: "warning",
    message: "Review dynamic code execution and the origin of its input.",
    start: name.startIndex,
    end: name.endIndex,
    line: name.startPosition.row + 1,
    column: name.startPosition.column + 1,
  };
}
function literal(node) {
  if (!node) return;
  if (
    [
      "true",
      "false",
      "boolean_literal",
      "boolean",
      "true_literal",
      "false_literal",
    ].includes(node.type)
  )
    return "boolean";
  if (
    [
      "integer",
      "integer_literal",
      "decimal_integer_literal",
      "real_literal",
      "float",
      "float_literal",
      "decimal_floating_point_literal",
    ].includes(node.type)
  )
    return "number";
  if (
    [
      "string",
      "string_literal",
      "encapsed_string",
      "verbatim_string_literal",
      "line_string_literal",
      "multi_line_string_literal",
    ].includes(node.type)
  )
    return "string";
}
export function reviewPrimitiveLiteral(node, language, filePath) {
  const known = types[language];
  if (!known) return;
  let type, value;
  if (node.type === "assignment" && language === "python") {
    type = node.childForFieldName("type");
    value = node.childForFieldName("right");
  } else if (node.type === "property_declaration" && language === "swift") {
    type = node.namedChildren
      .find((c) => c.type === "type_annotation")
      ?.childForFieldName("name");
    value = node.childForFieldName("value");
  } else if (
    node.type === "initialized_variable_definition" &&
    language === "dart"
  ) {
    type = node.namedChildren.find((c) => c.type === "type_identifier");
    value = node.childForFieldName("value");
  } else if (
    node.type === "variable_declarator" &&
    ["java", "c_sharp"].includes(language)
  ) {
    type = node.parent?.childForFieldName("type");
    value = node.childForFieldName("value") ?? node.namedChildren.at(-1);
  } else if (node.type === "property_declaration" && language === "kotlin") {
    const declaration = node.namedChildren.find(
      (c) => c.type === "variable_declaration",
    );
    type = declaration?.namedChildren.find((c) => c.type === "user_type");
    value = node.namedChildren.at(-1);
  } else if (
    node.type === "return_statement" ||
    (language === "swift" &&
      node.type === "control_transfer_statement" &&
      /^return\b/u.test(node.text)) ||
    (language === "kotlin" &&
      node.type === "jump_expression" &&
      node.text.startsWith("return"))
  ) {
    value =
      language === "swift"
        ? node.childForFieldName("result")
        : node.namedChildren[0];
    let parent = node.parent;
    for (let depth = 0; parent && depth < 64; depth++, parent = parent.parent) {
      if (/lambda|closure|anonymous|function_expression/.test(parent.type))
        return;
      if (language === "swift" && parent.type === "function_declaration") {
        type = parent.namedChildren.find((c) => c.type === "user_type");
        break;
      }
      if (language === "dart" && parent.type === "function_body") {
        let signature = parent.previousNamedSibling;
        if (signature?.type === "method_signature")
          signature = signature.namedChildren.find(
            (c) => c.type === "function_signature",
          );
        if (signature?.type === "function_signature")
          type = signature.namedChildren.find(
            (c) => c.type === "type_identifier",
          );
        break;
      }
      if (language === "java" && parent.type === "method_declaration") {
        type = parent.childForFieldName("type");
        break;
      }
      if (
        language === "c_sharp" &&
        ["method_declaration", "local_function_statement"].includes(parent.type)
      ) {
        type =
          parent.childForFieldName("returns") ??
          parent.childForFieldName("type");
        break;
      }
      if (language === "python" && parent.type === "function_definition") {
        type = parent.childForFieldName("return_type");
        break;
      }
      if (
        language === "php" &&
        ["function_definition", "method_declaration"].includes(parent.type)
      ) {
        type = parent.childForFieldName("return_type");
        break;
      }
      if (language === "kotlin" && parent.type === "function_declaration") {
        type = parent.namedChildren.find((c) => c.type === "user_type");
        break;
      }
    }
  }
  const declared = type?.text;
  const expected =
    declared && Object.hasOwn(known, declared) ? known[declared] : undefined;
  const actual = literal(value);
  // Numeric conversions differ between languages, so only compare boolean,
  // string and numeric families when the literal is plainly incompatible.
  if (
    !expected ||
    !actual ||
    expected === actual ||
    (language === "python" && expected === "number" && actual === "boolean")
  )
    return;
  return {
    filePath,
    ruleId: "incompatible-literal",
    severity: "warning",
    message: `Review ${actual} literal against declared type ${declared}; language coercion and project types may affect the result.`,
    start: value.startIndex,
    end: value.endIndex,
    line: value.startPosition.row + 1,
    column: value.startPosition.column + 1,
  };
}
