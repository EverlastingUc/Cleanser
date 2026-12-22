// Conservative checks for documented, statically visible top-level declarations.
// Member visibility and generated declarations require language-specific resolution.
const TYPES = {
  python: ["function_definition", "class_definition"],
  rust: [
    "function_item",
    "struct_item",
    "enum_item",
    "trait_item",
    "type_item",
  ],
  go: ["function_declaration", "method_declaration", "type_declaration"],
  java: [
    "class_declaration",
    "interface_declaration",
    "enum_declaration",
    "record_declaration",
  ],
  c_sharp: [
    "class_declaration",
    "interface_declaration",
    "struct_declaration",
    "enum_declaration",
    "record_declaration",
  ],
  c: [
    "function_definition",
    "declaration",
    "struct_specifier",
    "enum_specifier",
  ],
  cpp: [
    "function_definition",
    "declaration",
    "class_specifier",
    "struct_specifier",
    "enum_specifier",
  ],
  php: [
    "function_definition",
    "class_declaration",
    "interface_declaration",
    "trait_declaration",
    "enum_declaration",
  ],
  ruby: ["class", "module"],
  swift: [
    "function_declaration",
    "class_declaration",
    "protocol_declaration",
    "typealias_declaration",
  ],
  kotlin: [
    "function_declaration",
    "class_declaration",
    "object_declaration",
    "type_alias",
  ],
  dart: [
    "function_signature",
    "class_definition",
    "enum_declaration",
    "mixin_declaration",
    "type_alias",
  ],
};

function hasDescription(text) {
  return text
    .replace(/^\s*(?:\/\*\*|\/\/\/|\/\/|#|\*)/gm, "")
    .replace(/\*\/\s*$/g, "")
    .replace(/<[^>]*>/g, "")
    .split(/\r?\n/)
    .some((line) => {
      const value = line.trim();
      return value && !value.startsWith("@") && !/^[*\s/]*$/.test(value);
    });
}

function documentedComment(node, language) {
  let previous = node.previousNamedSibling;
  while (
    language === "rust" &&
    previous?.type === "attribute_item" &&
    previous.endPosition.row >= node.startPosition.row - 1
  ) {
    node = previous;
    previous = previous.previousNamedSibling;
  }
  if (!previous || previous.endPosition.row < node.startPosition.row - 1)
    return false;
  const comments = [];
  while (
    previous &&
    /comment/.test(previous.type) &&
    (comments.length === 0 ||
      previous.endPosition.row >= comments[0].startPosition.row - 1)
  ) {
    comments.unshift(previous);
    previous = previous.previousNamedSibling;
  }
  if (!comments.length) return false;
  const text = comments.map((comment) => comment.text).join("\n");
  const valid =
    language === "go"
      ? /^\/\//.test(text)
      : language === "ruby"
        ? /^#/.test(text)
        : ["rust", "swift", "dart", "c_sharp", "c", "cpp"].includes(language)
          ? /^(?:\/\/\/|\/\*\*)/.test(text)
          : /^\/\*\*/.test(text);
  return valid && hasDescription(text);
}

export function inspectLanguageDocumentation(node, language, filePath) {
  if (!TYPES[language]?.includes(node.type)) return undefined;
  const outer =
    node.parent?.type === "decorated_definition" ? node.parent : node;
  if (
    !outer.parent ||
    ![
      "module",
      "source_file",
      "program",
      "compilation_unit",
      "translation_unit",
      "namespace_definition",
    ].includes(outer.parent.type)
  )
    return undefined;
  let name = node.childForFieldName("name");
  if (language === "go" && node.type === "type_declaration")
    name = node.namedChildren
      .find((child) => child.type === "type_spec")
      ?.childForFieldName("name");
  if (!name && ["c", "cpp"].includes(language)) {
    name = node.childForFieldName("declarator");
    if (
      node.type === "declaration" &&
      (name?.type !== "function_declarator" ||
        !["identifier", "field_identifier", "qualified_identifier"].includes(
          name.childForFieldName("declarator")?.type,
        ))
    )
      return undefined;
    while (name?.childForFieldName("declarator"))
      name = name.childForFieldName("declarator");
  }
  if (!name && ["kotlin", "swift"].includes(language))
    name = node.namedChildren.find((child) =>
      ["simple_identifier", "type_identifier"].includes(child.type),
    );
  if (!name) return undefined;
  const prefix = node.text.slice(
    0,
    Math.max(0, name.startIndex - node.startIndex),
  );
  if (
    ["python", "ruby", "dart"].includes(language) &&
    name.text.startsWith("_")
  )
    return undefined;
  if (language === "go" && !/^[A-Z]/.test(name.text)) return undefined;
  if (language === "rust" && !/\bpub\s+(?!\()/u.test(prefix)) return undefined;
  if (
    ["java", "c_sharp", "swift"].includes(language) &&
    !/\b(?:public|open)\b/u.test(prefix)
  )
    return undefined;
  if (
    language === "kotlin" &&
    /\b(?:private|internal|protected)\b/u.test(prefix)
  )
    return undefined;
  if (["c", "cpp"].includes(language) && /\bstatic\b/u.test(prefix))
    return undefined;
  let documented;
  if (language === "python") {
    const first = node
      .childForFieldName("body")
      ?.namedChildren.find((child) => child.type !== "comment");
    const value =
      first?.type === "expression_statement"
        ? first.namedChildren[0]
        : undefined;
    documented =
      value?.type === "string" && /^(?:[rRuU])?['"]/u.test(value.text);
  } else documented = documentedComment(outer, language);
  if (documented) return undefined;
  const isFunction =
    /function|method/.test(node.type) || node.type === "declaration";
  return {
    filePath,
    ruleId: isFunction
      ? "missing-function-documentation"
      : "missing-public-documentation",
    severity: "info",
    message:
      "Public declaration has no " +
      (language === "python" ? "docstring" : "documentation comment") +
      ": " +
      name.text +
      ".",
    start: name.startIndex,
    end: name.endIndex,
    line: name.startPosition.row + 1,
    column: name.startPosition.column + 1,
  };
}
