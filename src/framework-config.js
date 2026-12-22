import path from "node:path";
import sax from "sax";
import { inspectData } from "./data-analysis.js";
import { withLanguageSyntaxTree } from "./polyglot.js";

function json(source) {
  const value = JSON.parse(source);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid JSON object");
  return value;
}

function nodeManifest(ctx, file, source, evidence, report) {
  const manifest = json(source);
  const refs = [
    manifest.main,
    ...(typeof manifest.bin === "string"
      ? [manifest.bin]
      : Object.values(manifest.bin ?? {})),
  ];
  for (const ref of refs) {
    // Extensionless main entries can use Node's directory/extension resolution.
    if (typeof ref !== "string" || !/\.[cm]?jsx?$/.test(ref)) continue;
    evidence(0, "Node.js literal executable entry");
    if (ctx.target(file, ref) === false)
      report(
        0,
        "node-missing-entry",
        "A literal JavaScript main or bin entry is missing from the scanned project; it may be generated.",
      );
  }
}

function angularConfig(ctx, file, source, evidence, report) {
  const manifest = json(source);
  for (const project of Object.values(manifest.projects ?? {})) {
    if (!project || typeof project !== "object") continue;
    evidence(0, "Angular workspace project");
    for (const key of ["root", "sourceRoot"]) {
      if (
        typeof project[key] === "string" &&
        project[key] &&
        ctx.directory(file, project[key]) === false
      )
        report(
          0,
          "angular-missing-project-directory",
          "Angular workspace references a literal project or source directory missing from the scanned project.",
        );
    }
  }
}

async function dotnet(ctx, file, source, evidence, report) {
  const issues = await inspectData(source, file + ".xml");
  if (issues.length)
    return ctx.skip(file, "Invalid or unsupported MSBuild XML.");
  const parser = sax.parser(true, {
    xmlns: true,
    strictEntities: true,
    position: true,
  });
  const stack = [];
  const frameworks = new Set();
  parser.onopentag = (tag) => {
    const name = tag.local;
    const get = (key) =>
      Object.values(tag.attributes).find((a) => !a.uri && a.local === key)
        ?.value;
    const conditional =
      stack.some((item) => item.conditional) || get("Condition") !== undefined;
    stack.push({ name, conditional });
    if (stack[0].name !== "Project" || conditional) return;
    const offset = Math.max(0, parser.startTagPosition - 1);
    if (name === "ProjectReference" && stack.at(-2)?.name === "ItemGroup") {
      const ref = get("Include")?.replaceAll("\\", "/");
      if (ref && /\.csproj$/i.test(ref)) {
        evidence(offset, "MSBuild literal project reference");
        if (ctx.target(file, ref) === false)
          report(
            offset,
            "dotnet-missing-project-reference",
            "An unconditional literal ProjectReference is missing from the scanned project.",
          );
      }
    }
    if (
      ["TargetFramework", "TargetFrameworks"].includes(name) &&
      stack.at(-2)?.name === "PropertyGroup"
    ) {
      evidence(offset, "MSBuild target framework property");
      if (frameworks.size && !frameworks.has(name))
        report(
          offset,
          "dotnet-target-framework-conflict",
          "Project declares unconditional TargetFramework and TargetFrameworks properties; review the effective build configuration.",
        );
      frameworks.add(name);
    }
  };
  parser.onclosetag = () => stack.pop();
  parser.write(source).close();
}

function tomlLiteral(node) {
  if (node?.type !== "string") return undefined;
  return /^(["'])([^"'\\\r\n]+)\1$/.exec(node.text)?.[2];
}

async function cargo(ctx, file, source) {
  if ((await inspectData(source, file)).length)
    return ctx.skip(file, "Invalid or unsupported Cargo TOML.");
  const result = await withLanguageSyntaxTree(source, file, (root) => {
    function check(pair, dependency) {
      if (pair.type !== "pair" || pair.firstNamedChild?.text !== "path") return;
      const value = tomlLiteral(pair.namedChildren[1]);
      if (!value) return;
      const target = dependency ? path.posix.join(value, "Cargo.toml") : value;
      ctx.evidence(
        file,
        source,
        pair.startIndex,
        "Cargo literal path",
        pair.startPosition,
      );
      if (ctx.target(file, target) === false)
        ctx.report(
          file,
          source,
          pair.startIndex,
          dependency
            ? "cargo-missing-path-dependency"
            : "cargo-missing-target-path",
          "A literal Cargo manifest path is missing from the scanned project.",
          "review",
          pair.startPosition,
        );
    }
    for (const table of root.namedChildren) {
      if (!["table", "table_array_element"].includes(table.type)) continue;
      const section = table.firstNamedChild?.text;
      if (["lib", "bin", "example", "test", "bench"].includes(section)) {
        for (const pair of table.namedChildren.slice(1)) check(pair, false);
      } else if (/^(?:dev-|build-)?dependencies\.[\w-]+$/.test(section)) {
        for (const pair of table.namedChildren.slice(1)) check(pair, true);
      } else if (/^(?:dev-|build-)?dependencies$/.test(section)) {
        for (const pair of table.namedChildren.slice(1))
          if (
            pair.type === "pair" &&
            pair.namedChildren[1]?.type === "inline_table"
          )
            for (const entry of pair.namedChildren[1].namedChildren)
              check(entry, true);
      }
    }
    return true;
  });
  if (!result) ctx.skip(file, "Unsupported Cargo TOML syntax.");
}

function goModule(ctx, file, source, evidence, report) {
  let modules = 0,
    replacing = false,
    offset = 0;
  for (const line of source.split(/(?<=\n)/)) {
    // Quoted/raw-string paths are not inspected by this intentionally narrow scanner.
    const content = line.replace(/\/\/.*$/, "").trim();
    if (/^module\s+\S+$/.test(content)) {
      evidence(offset, "Go module directive");
      if (++modules > 1)
        report(
          offset,
          "go-duplicate-module",
          "go.mod contains multiple module directives.",
        );
    }
    if (content === "replace (") replacing = true;
    else if (content === ")") replacing = false;
    else if (replacing || /^replace\s/.test(content)) {
      const match =
        /^(?:replace\s+)?[\w./~-]+(?:\s+v[^\s]+)?\s+=>\s+(\.\.?\/[\w./-]+)$/.exec(
          content,
        );
      if (match) {
        evidence(offset, "Go local replacement");
        if (ctx.target(file, path.posix.join(match[1], "go.mod")) === false)
          report(
            offset,
            "go-missing-local-replacement",
            "A literal local Go module replacement has no go.mod in the scanned project.",
          );
      }
    }
    offset += line.length;
  }
  if (!modules)
    report(
      0,
      "go-missing-module",
      "No ordinary module directive was recognized in go.mod; review the module declaration.",
    );
}

// Read literal top-level commands without running CMake. Skip bracket/quoted
// text, comments and conditional, function, macro or loop bodies.
function cmakeCommands(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const start = index;
    if (/\s/.test(source[index])) {
      index++;
      continue;
    }
    const comment = source[index] === "#";
    const bracket = /^\[(=*)\[/.exec(source.slice(index + (comment ? 1 : 0)));
    if (bracket) {
      const end = "]" + bracket[1] + "]";
      const valueStart = index + (comment ? 1 : 0) + bracket[0].length;
      const closing = source.indexOf(end, valueStart);
      if (closing < 0) return undefined;
      index = closing + end.length;
      if (!comment)
        tokens.push({
          value: source.slice(valueStart, closing),
          start,
          literal: false,
        });
      continue;
    }
    if (comment) {
      const end = source.indexOf("\n", index);
      index = end === -1 ? source.length : end;
      continue;
    }
    if (source[index] === '"') {
      const m = /^"((?:[^"\\]|\\[\s\S])*)"/.exec(source.slice(index));
      if (!m) return undefined;
      tokens.push({ value: m[1], start, literal: !m[1].includes("\\") });
      index += m[0].length;
      continue;
    }
    const match = /^(?:[()]|(?:[^\s()#"\\]|\\[\s\S])+)/.exec(
      source.slice(index),
    );
    if (!match) return undefined;
    tokens.push({
      value: match[0],
      start,
      literal: !match[0].includes("\\"),
      paren: /^[()]$/.test(match[0]),
    });
    index += match[0].length;
  }
  const commands = [];
  let blocks = 0;
  for (let i = 0; i < tokens.length;) {
    const name = tokens[i++];
    if (
      !/^[A-Za-z_]\w*$/.test(name.value) ||
      !tokens[i]?.paren ||
      tokens[i++].value !== "("
    )
      return undefined;
    const args = [];
    let depth = 1;
    while (i < tokens.length && depth) {
      const token = tokens[i++];
      if (token.paren && token.value === "(") depth++;
      if (token.paren && token.value === ")") depth--;
      if (depth) args.push(token);
    }
    if (depth) return undefined;
    const command = name.value.toLowerCase();
    if (/^end(?:if|function|macro|foreach|while|block)$/.test(command)) {
      if (!blocks) return undefined;
      blocks--;
    } else if (/^(?:if|function|macro|foreach|while|block)$/.test(command))
      blocks++;
    else if (!blocks) commands.push({ command, args, start: name.start });
  }
  return blocks ? undefined : commands;
}

function cmake(ctx, file, source, evidence, report) {
  const commands = cmakeCommands(source);
  if (!commands)
    return ctx.skip(file, "Unsupported or unbalanced CMake command syntax.");
  const targets = new Set();
  for (const { command, args, start } of commands) {
    const arg = args[0];
    if (!arg?.literal || !/^[\w./-]+$/.test(arg.value)) continue;
    if (command === "add_subdirectory") {
      evidence(start, "CMake literal subdirectory");
      if (
        ctx.target(file, path.posix.join(arg.value, "CMakeLists.txt")) === false
      )
        report(
          start,
          "cmake-missing-subdirectory",
          "A top-level literal add_subdirectory has no CMakeLists.txt in the scanned project.",
        );
    }
    if (
      ["add_library", "add_executable", "add_custom_target"].includes(command)
    ) {
      evidence(start, "CMake literal target");
      if (targets.has(arg.value))
        report(
          start,
          "cmake-duplicate-target",
          "Top-level commands declare the same literal CMake target more than once.",
        );
      targets.add(arg.value);
    }
  }
}

export async function inspectFrameworkConfig(ctx, file, source) {
  const base = path.posix.basename(file);
  const evidence = (offset, kind) => ctx.evidence(file, source, offset, kind);
  const report = (offset, rule, message) =>
    ctx.report(file, source, offset, rule, message, "review");
  if (ctx.id === 228 && base === "package.json")
    nodeManifest(ctx, file, source, evidence, report);
  if (ctx.id === 226 && base === "angular.json")
    angularConfig(ctx, file, source, evidence, report);
  if (ctx.id === 235 && /\.csproj$/i.test(base))
    await dotnet(ctx, file, source, evidence, report);
  if (ctx.id === 236 && base === "Cargo.toml") await cargo(ctx, file, source);
  if (ctx.id === 237 && base === "go.mod")
    goModule(ctx, file, source, evidence, report);
  if (ctx.id === 238 && base.toLowerCase() === "cmakelists.txt")
    cmake(ctx, file, source, evidence, report);
}
