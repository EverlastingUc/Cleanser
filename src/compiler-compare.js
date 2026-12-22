import path from "node:path";
import fs from "node:fs/promises";
import ts from "typescript";
import { comparePolyglotCompilerOutput } from "./polyglot-compiler.js";

const JAVASCRIPT_TYPESCRIPT_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
]);

function canonicalLiteral(node) {
  if (ts.isNoSubstitutionTemplateLiteral(node))
    return JSON.stringify(node.rawText ?? node.text);
  if (ts.isStringLiteralLike(node) || ts.isJsxText(node))
    return JSON.stringify(node.text);
  if (ts.isNumericLiteral(node)) {
    const numericValue = Number(node.text.replaceAll("_", ""));
    return Number.isNaN(numericValue) ? node.text : String(numericValue);
  }
  if (ts.isBigIntLiteral(node)) {
    try {
      return BigInt(
        node.text.replaceAll("_", "").replace(/n$/i, ""),
      ).toString();
    } catch {
      return node.text;
    }
  }
  if (
    node.kind === ts.SyntaxKind.TemplateHead ||
    node.kind === ts.SyntaxKind.TemplateMiddle ||
    node.kind === ts.SyntaxKind.TemplateTail
  ) {
    return JSON.stringify(node.rawText ?? node.text);
  }
  if (ts.isRegularExpressionLiteral(node)) return node.text;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  return undefined;
}

function syntaxStructure(node) {
  if (
    ts.isParenthesizedExpression(node) &&
    !ts.isStringLiteralLike(node.expression)
  ) {
    // Optional-chain boundaries and directive prologues affect behavior.
    if (!(node.expression.flags & ts.NodeFlags.OptionalChain))
      return syntaxStructure(node.expression);
  }
  const literal = canonicalLiteral(node);
  const children = [];
  ts.forEachChild(node, (child) => {
    children.push(syntaxStructure(child));
  });
  return [
    ts.SyntaxKind[node.kind],
    node.flags & ts.NodeFlags.OptionalChain,
    literal,
    children,
  ];
}

function serializeSyntax(node) {
  return JSON.stringify(syntaxStructure(node));
}

function serializeGeneratedOutput(source, fileName) {
  const tree = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  if (tree.parseDiagnostics.length)
    throw new Error("Generated compiler output could not be parsed.");
  return serializeSyntax(tree);
}

export async function compareLanguageCompilerOutput(
  original,
  formatted,
  fileName,
  options,
) {
  const comparison = compareCompilerOutput(original, formatted, fileName);
  if (comparison.applicable) return comparison;
  return comparePolyglotCompilerOutput(
    original,
    formatted,
    fileName,
    serializeGeneratedOutput,
    options,
  );
}

function transpile(source, fileName) {
  const result = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
      experimentalDecorators: true,
      sourceMap: false,
      inlineSourceMap: false,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length > 0) {
    const message = ts.flattenDiagnosticMessageText(errors[0].messageText, " ");
    throw new Error(`TypeScript could not emit ${fileName}: ${message}`);
  }
  const scriptKind = /\.[jt]sx$/i.test(fileName)
    ? ts.ScriptKind.JSX
    : ts.ScriptKind.JS;
  const outputFile = ts.createSourceFile(
    scriptKind === ts.ScriptKind.JSX ? "compiled.jsx" : "compiled.js",
    result.outputText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  if (outputFile.parseDiagnostics.length > 0) {
    const message = ts.flattenDiagnosticMessageText(
      outputFile.parseDiagnostics[0].messageText,
      " ",
    );
    throw new Error(
      `Compiler output for ${fileName} could not be parsed: ${message}`,
    );
  }
  return serializeSyntax(outputFile);
}

export function compareCompilerOutput(original, formatted, fileName) {
  if (typeof original !== "string" || typeof formatted !== "string") {
    throw new TypeError("Compiler comparison inputs must be strings.");
  }
  if (typeof fileName !== "string" || fileName.length === 0) {
    throw new TypeError(
      "A source file path is required for compiler comparison.",
    );
  }
  const extension = path.extname(fileName).toLowerCase();
  if (!JAVASCRIPT_TYPESCRIPT_EXTENSIONS.has(extension)) {
    return {
      applicable: false,
      equivalent: true,
      difference: undefined,
      method: "not-applicable",
    };
  }
  try {
    const before = transpile(original, fileName);
    const after = transpile(formatted, fileName);
    return {
      applicable: true,
      equivalent: before === after,
      difference:
        before === after
          ? undefined
          : "TypeScript emitted different JavaScript syntax trees.",
      method: "typescript-transpile-ast",
    };
  } catch (error) {
    return {
      applicable: true,
      equivalent: false,
      difference: error.message,
      method: "typescript-transpile-ast",
    };
  }
}

// Compile both versions using the same project options. Outputs stay in memory;
// compiler plugins, build scripts and emitted programs are never executed.
export async function compareProjectCompilerOutput(
  root,
  replacements = new Map(),
) {
  const inputRoot = path.resolve(root);
  const absoluteRoot = await fs.realpath(inputRoot);
  const configPath = path.join(absoluteRoot, "tsconfig.json");
  try {
    const stat = await fs.lstat(configPath);
    if (!stat.isFile() || stat.isSymbolicLink())
      return {
        configured: true,
        equivalent: false,
        differences: ["tsconfig.json must be a regular file."],
      };
  } catch (error) {
    if (error.code === "ENOENT")
      return { configured: false, equivalent: false, differences: [] };
    throw error;
  }
  function inside(rootPath, filePath) {
    const relative = path.relative(rootPath, filePath);
    return (
      relative !== ".." &&
      !relative.startsWith(".." + path.sep) &&
      !path.isAbsolute(relative)
    );
  }
  const keyFor = (file) => {
    const normalized = path.resolve(file);
    return ts.sys.useCaseSensitiveFileNames
      ? normalized
      : normalized.toLowerCase();
  };
  const overlays = new Map();
  for (const [file, source] of replacements) {
    if (typeof source !== "string")
      throw new TypeError("Replacement sources must be strings.");
    const resolved = path.resolve(file);
    // The caller may use a short Windows path (or a root directory alias).
    // Validate both the lexical path and the actual filesystem target.
    if (!inside(inputRoot, resolved) && !inside(absoluteRoot, resolved))
      throw new Error(
        "Compiler comparison replacement is outside the project.",
      );
    const stat = await fs.lstat(resolved);
    const actual = await fs.realpath(resolved);
    if (!inside(absoluteRoot, actual))
      throw new Error(
        "Compiler comparison replacement is outside the project.",
      );
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error(
        "Compiler comparison replacement must be a regular source file.",
      );
    overlays.set(keyFor(actual), source);
    overlays.set(keyFor(resolved), source);
  }
  const projects = [];
  const visited = new Set();
  const active = new Set();
  const differences = [];
  async function load(file) {
    const resolved = path.resolve(file);
    const relative = path.relative(absoluteRoot, resolved);
    if (
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    ) {
      differences.push("Project reference is outside the project root.");
      return;
    }
    let real;
    try {
      real = await fs.realpath(resolved);
      const stat = await fs.lstat(resolved);
      const rel = path.relative(absoluteRoot, real);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        rel === ".." ||
        rel.startsWith(".." + path.sep) ||
        path.isAbsolute(rel)
      )
        throw new Error();
    } catch {
      differences.push("Cannot read project configuration: " + relative);
      return;
    }
    if (active.has(real)) {
      differences.push("Circular project reference: " + relative);
      return;
    }
    if (visited.has(real)) return;
    if (visited.size >= 256) {
      differences.push("Project reference limit exceeded (256).");
      return;
    }
    visited.add(real);
    active.add(real);
    const read = ts.readConfigFile(real, ts.sys.readFile);
    if (read.error)
      differences.push(
        ts.flattenDiagnosticMessageText(read.error.messageText, " "),
      );
    else {
      const parsed = ts.parseJsonConfigFileContent(
        read.config,
        ts.sys,
        path.dirname(real),
        undefined,
        real,
      );
      for (const error of parsed.errors)
        differences.push(
          ts.flattenDiagnosticMessageText(error.messageText, " "),
        );
      projects.push({ file: real, parsed });
      for (const reference of parsed.projectReferences ?? [])
        await load(ts.resolveProjectReferencePath(reference));
    }
    active.delete(real);
  }
  await load(configPath);
  if (differences.length)
    return { configured: true, equivalent: false, differences };

  function emitProject(project, useOverlay) {
    const { parsed } = project;
    const virtual = path.join(
      path.dirname(project.file),
      ".cleanser-virtual-emit",
    );
    const options = {
      ...parsed.options,
      noEmit: false,
      noEmitOnError: true,
      emitDeclarationOnly: false,
      incremental: Boolean(parsed.options.composite),
      tsBuildInfoFile: undefined,
      outDir: virtual,
      declarationDir:
        parsed.options.declaration || parsed.options.composite
          ? virtual
          : undefined,
      disableSourceOfProjectReferenceRedirect: false,
    };
    const host = ts.createCompilerHost(options);
    host.useSourceOfProjectReferenceRedirect = () => true;
    const originalGetSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (
      fileName,
      languageVersion,
      onError,
      shouldCreateNewSourceFile,
    ) => {
      const source = useOverlay ? overlays.get(keyFor(fileName)) : undefined;
      return source === undefined
        ? originalGetSourceFile(
            fileName,
            languageVersion,
            onError,
            shouldCreateNewSourceFile,
          )
        : ts.createSourceFile(fileName, source, languageVersion, true);
    };
    const outputs = new Map();
    host.writeFile = (fileName, data) => {
      if (/\.(?:map|tsbuildinfo)$/i.test(fileName)) return;
      const key = path.relative(virtual, fileName).split(path.sep).join("/");
      const kind = /\.[cm]?tsx?$/i.test(fileName)
        ? ts.ScriptKind.TS
        : /\.jsx$/i.test(fileName)
          ? ts.ScriptKind.JSX
          : /\.[cm]?js$/i.test(fileName)
            ? ts.ScriptKind.JS
            : undefined;
      if (kind === undefined) outputs.set(key, data);
      else {
        const tree = ts.createSourceFile(
          fileName,
          data,
          ts.ScriptTarget.Latest,
          true,
          kind,
        );
        if (tree.parseDiagnostics.length)
          throw new Error("Invalid compiler output: " + key);
        outputs.set(key, serializeSyntax(tree));
      }
    };
    if (!parsed.fileNames.length) return outputs;
    const program = ts.createProgram({
      rootNames: parsed.fileNames,
      options,
      host,
      projectReferences: parsed.projectReferences,
    });
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.category === ts.DiagnosticCategory.Error);
    if (errors.length)
      throw new Error(
        ts.flattenDiagnosticMessageText(errors[0].messageText, " "),
      );
    const emitted = program.emit();
    if (
      emitted.emitSkipped ||
      emitted.diagnostics.some(
        (d) => d.category === ts.DiagnosticCategory.Error,
      )
    )
      throw new Error("TypeScript could not emit project output.");
    return outputs;
  }
  for (const project of projects) {
    try {
      const before = emitProject(project, false);
      const after = emitProject(project, true);
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        if (before.get(key) !== after.get(key))
          differences.push(
            path
              .relative(absoluteRoot, project.file)
              .split(path.sep)
              .join("/") +
              ": " +
              key,
          );
      }
    } catch (error) {
      differences.push(
        path.relative(absoluteRoot, project.file).split(path.sep).join("/") +
          ": " +
          error.message,
      );
    }
  }
  return {
    configured: true,
    equivalent: differences.length === 0,
    differences,
  };
}
