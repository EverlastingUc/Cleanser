import fs from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function formatDiagnostic(diagnostic, root) {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
  let filePath;
  let line = 1;
  let column = 1;
  if (diagnostic.file) {
    filePath = path.relative(root, diagnostic.file.fileName);
    if (diagnostic.start !== undefined) {
      const location = diagnostic.file.getLineAndCharacterOfPosition(
        diagnostic.start,
      );
      line = location.line + 1;
      column = location.character + 1;
    }
  }
  return {
    filePath: filePath?.split(path.sep).join("/"),
    line,
    column,
    code: diagnostic.code,
    category: ts.DiagnosticCategory[diagnostic.category].toLowerCase(),
    message,
  };
}

// Follow TypeScript solution references without building or writing declarations.
export async function typecheckProject({ root = process.cwd() } = {}) {
  const absoluteRoot = await fs.realpath(path.resolve(root));
  const configPath = path.join(absoluteRoot, "tsconfig.json");
  let stats;
  try {
    stats = await fs.lstat(configPath);
  } catch (error) {
    if (error.code === "ENOENT")
      return { configured: false, fileCount: 0, diagnostics: [] };
    throw new Error(`Could not inspect tsconfig.json: ${error.message}`, {
      cause: error,
    });
  }
  if (stats.isSymbolicLink() || !stats.isFile())
    throw new Error("tsconfig.json must be a regular project file.");

  const diagnostics = [];
  const files = new Set();
  const visited = new Set();
  const active = new Set();
  function problem(filePath, code, message) {
    diagnostics.push({
      filePath,
      line: 1,
      column: 1,
      code,
      category: "error",
      message,
    });
  }
  async function checkConfig(candidate) {
    const requested = path.resolve(candidate);
    const relative = path.relative(absoluteRoot, requested);
    const display = relative.split(path.sep).join("/");
    if (
      relative.startsWith(".." + path.sep) ||
      relative === ".." ||
      path.isAbsolute(relative)
    ) {
      problem(
        "tsconfig.json",
        90001,
        "Project reference is outside the project root.",
      );
      return;
    }
    let resolved;
    try {
      resolved = await fs.realpath(requested);
      const stat = await fs.lstat(requested);
      const realRelative = path.relative(absoluteRoot, resolved);
      if (
        stat.isSymbolicLink() ||
        !stat.isFile() ||
        realRelative === ".." ||
        realRelative.startsWith(".." + path.sep) ||
        path.isAbsolute(realRelative)
      ) {
        problem(
          display,
          90002,
          "Project reference must be a regular file inside the project root.",
        );
        return;
      }
    } catch {
      problem(
        display,
        90002,
        "Could not read referenced project configuration.",
      );
      return;
    }
    if (active.has(resolved)) {
      problem(display, 90003, "Circular TypeScript project reference.");
      return;
    }
    if (visited.has(resolved)) return;
    if (visited.size >= 256) {
      problem(
        display,
        90004,
        "TypeScript project reference limit exceeded (256).",
      );
      return;
    }
    visited.add(resolved);
    active.add(resolved);
    const read = ts.readConfigFile(resolved, ts.sys.readFile);
    let errors = [];
    if (read.error) errors.push(read.error);
    else {
      const parsed = ts.parseJsonConfigFileContent(
        read.config,
        ts.sys,
        path.dirname(resolved),
        undefined,
        resolved,
      );
      errors.push(...parsed.errors);
      for (const name of parsed.fileNames) files.add(path.resolve(name));
      if (!errors.length && parsed.fileNames.length) {
        const options = {
          ...parsed.options,
          noEmit: true,
          incremental: Boolean(parsed.options.composite),
          tsBuildInfoFile: undefined,
          disableSourceOfProjectReferenceRedirect: false,
        };
        const host = ts.createCompilerHost(options);
        host.useSourceOfProjectReferenceRedirect = () => true;
        host.writeFile = () => {
          throw new Error("Type checking cannot write files.");
        };
        const program = ts.createProgram({
          rootNames: parsed.fileNames,
          options,
          projectReferences: parsed.projectReferences,
          host,
        });
        errors.push(...ts.getPreEmitDiagnostics(program));
      }
      if (!parsed.errors.length) {
        for (const reference of parsed.projectReferences ?? [])
          await checkConfig(ts.resolveProjectReferencePath(reference));
      }
    }
    diagnostics.push(
      ...errors.map((item) => formatDiagnostic(item, absoluteRoot)),
    );
    active.delete(resolved);
  }
  await checkConfig(configPath);
  const unique = [
    ...new Map(
      diagnostics.map((item) => [JSON.stringify(item), item]),
    ).values(),
  ];
  unique.sort(
    (left, right) =>
      compareText(left.filePath ?? "", right.filePath ?? "") ||
      left.line - right.line ||
      left.column - right.column ||
      left.code - right.code ||
      compareText(left.message, right.message),
  );
  return { configured: true, fileCount: files.size, diagnostics: unique };
}
