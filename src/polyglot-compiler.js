import fs from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { findDotnetCompiler } from "./dotnet-compiler.js";

const execute = promisify(execFile);
const MAX_SOURCE = 2 * 1024 * 1024;
const MAX_OUTPUT = 16 * 1024 * 1024;
const TIMEOUT = 60_000;

// Compile to code objects only. Exclude debug locations, but retain executable
// instructions, exception tables, signatures, locals and nested code objects.
const PYTHON = String.raw`
import json, types, sys, struct
def value(v):
    if isinstance(v, types.CodeType):
        return ["code", v.co_name, getattr(v, "co_qualname", v.co_name), v.co_argcount,
            getattr(v, "co_posonlyargcount", 0), v.co_kwonlyargcount, v.co_nlocals,
            v.co_stacksize, v.co_flags, v.co_code.hex(), getattr(v, "co_exceptiontable", b"").hex(),
            [value(c) for c in v.co_consts], v.co_names, v.co_varnames,
            v.co_freevars, v.co_cellvars]
    if isinstance(v, tuple): return ["tuple", [value(c) for c in v]]
    if isinstance(v, frozenset): return ["frozenset", sorted(json.dumps(value(c)) for c in v)]
    if isinstance(v, float): return ["float", struct.pack(">d", v).hex()]
    if isinstance(v, complex): return ["complex", value(v.real), value(v.imag)]
    return [type(v).__name__, repr(v)]
with open(sys.argv[1], "rb") as source:
    print(json.dumps(value(compile(source.read(), "input.py", "exec", dont_inherit=True, optimize=0))))
`;

// SQLite prepares EXPLAIN in an isolated in-memory DB. The authorizer refuses
// schema changes, writes, attachments, pragmas and extension loading.
const SQL = String.raw`
import sqlite3, sys, json
db = sqlite3.connect(":memory:")
if hasattr(db, "enable_load_extension"): db.enable_load_extension(False)
allowed = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION}
if hasattr(sqlite3, "SQLITE_RECURSIVE"): allowed.add(sqlite3.SQLITE_RECURSIVE)
def authorize(action, a, b, c, d):
    if action not in allowed or (action == sqlite3.SQLITE_FUNCTION and (b or "").lower() == "load_extension"):
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK
db.set_authorizer(authorize)
with open(sys.argv[1], encoding="utf-8") as source:
    rows = db.execute("EXPLAIN " + source.read()).fetchall()
print(json.dumps(rows))
`;

const PHP = String.raw`
$tokens = token_get_all(file_get_contents($argv[1]), TOKEN_PARSE);
$out = [];
foreach ($tokens as $token) {
    if (is_array($token)) {
        if ($token[0] === T_OPEN_TAG) $out[] = [$token[0], rtrim($token[1])];
        else if ($token[0] !== T_WHITESPACE) $out[] = [$token[0], $token[1]];
    } else $out[] = $token;
}
echo json_encode($out, JSON_THROW_ON_ERROR);
`;

const POWERSHELL = String.raw`
$tokens = $null
$errors = $null
$null = [System.Management.Automation.Language.Parser]::ParseInput(
    [System.IO.File]::ReadAllText($env:CLEANSER_INPUT), [ref]$tokens, [ref]$errors)
if ($errors.Count -gt 0) { throw ($errors[0].Message) }
ConvertTo-Json -InputObject @($tokens | ForEach-Object { [ordered]@{ kind = $_.Kind.ToString(); text = $_.Text } }) -Compress -Depth 4
`;

const specs = [
  {
    extensions: [".py"],
    method: "python-bytecode",
    tools: ["python3", "python"],
    args: ({ input }) => ["-I", "-S", "-c", PYTHON, input],
    stdout: true,
  },
  {
    extensions: [".c", ".h"],
    method: "c-assembly",
    tools: ["gcc", "clang"],
    args: ({ input, output }) => [
      "-x",
      "c",
      "-S",
      "-O0",
      "-g0",
      input,
      "-o",
      path.join(output, "unit.s"),
    ],
  },
  {
    extensions: [".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"],
    method: "cpp-assembly",
    tools: ["g++", "clang++"],
    args: ({ input, output }) => [
      "-x",
      "c++",
      "-S",
      "-O0",
      "-g0",
      input,
      "-o",
      path.join(output, "unit.s"),
    ],
  },
  {
    extensions: [".rs"],
    method: "rust-llvm-ir",
    tools: ["rustc"],
    rust: true,
    args: ({ input, output }) => [
      "--crate-name",
      "cleanser_input",
      "--crate-type",
      "lib",
      "--edition",
      "2021",
      "--emit",
      "llvm-ir",
      "-o",
      path.join(output, "unit.ll"),
      input,
    ],
  },
  {
    extensions: [".java"],
    method: "java-class-files",
    tools: ["javac", "java"],
    java: true,
    args: ({ input, output, empty, tool }) => [
      ...(tool === "java"
        ? ["-m", "jdk.compiler/com.sun.tools.javac.Main"]
        : []),
      "-proc:none",
      "-g:none",
      "-encoding",
      "UTF-8",
      "-classpath",
      empty,
      "-sourcepath",
      empty,
      "-d",
      output,
      input,
    ],
  },
  {
    extensions: [".cs"],
    method: "csharp-assembly",
    tools: ["csc", "dotnet"],
    dotnet: true,
    args: ({ input, output, sdk }) => [
      ...(sdk
        ? [
            "exec",
            sdk.compiler,
            "/nostdlib+",
            ...sdk.references.map((file) => "/reference:" + file),
          ]
        : []),
      "/nologo",
      "/noconfig",
      "/target:library",
      "/deterministic",
      "/debug-",
      "/out:" + path.join(output, "unit.dll"),
      input,
    ],
  },
  {
    extensions: [".go"],
    method: "go-object",
    tools: ["go"],
    args: ({ input, output }) => [
      "tool",
      "compile",
      "-p",
      "cleanser.input",
      "-o",
      path.join(output, "unit.o"),
      input,
    ],
    go: true,
  },
  {
    extensions: [".php"],
    method: "php-parser-tokens",
    tools: ["php"],
    php: true,
    args: ({ input, phpExtension }) => [
      "-n",
      "-d",
      "display_errors=stderr",
      "-d",
      "log_errors=0",
      ...(phpExtension ? ["-d", "extension=tokenizer"] : []),
      "-r",
      PHP,
      input,
    ],
    stdout: true,
  },
  {
    extensions: [".rb"],
    method: "ruby-bytecode",
    tools: ["ruby"],
    args: ({ input }) => [
      "--disable-gems",
      "-e",
      "STDOUT.binmode; STDOUT.write(RubyVM::InstructionSequence.compile(File.binread(ARGV[0]), 'input.rb', 'input.rb').to_binary)",
      input,
    ],
    stdout: true,
  },
  {
    extensions: [".swift"],
    method: "swift-llvm-ir",
    tools: ["swiftc"],
    args: ({ input, output }) => [
      "-emit-ir",
      "-module-name",
      "CleanserInput",
      "-o",
      path.join(output, "unit.ll"),
      input,
    ],
  },
  {
    extensions: [".kt"],
    method: "kotlin-class-files",
    tools: ["kotlinc"],
    args: ({ input, output, empty }) => [
      "-classpath",
      empty,
      "-d",
      output,
      input,
    ],
  },
  {
    extensions: [".dart"],
    method: "dart-kernel",
    tools: ["dart"],
    args: ({ input, output }) => [
      "compile",
      "kernel",
      "-o",
      path.join(output, "unit.dill"),
      input,
    ],
  },
  {
    extensions: [".lua"],
    method: "lua-bytecode",
    tools: ["luac", "luac5.4", "luac5.3", "texluac"],
    args: ({ input, output }) => [
      "-s",
      "-o",
      path.join(output, "unit.luac"),
      input,
    ],
  },
  {
    extensions: [".sql"],
    method: "sqlite-explain",
    tools: ["python3", "python"],
    args: ({ input }) => ["-I", "-S", "-c", SQL, input],
    stdout: true,
  },
  {
    extensions: [".sh", ".bash", ".zsh", ".ksh", ".bats"],
    method: "shell-parser-output",
    bundled: "shell",
  },
  {
    extensions: [".ps1", ".psm1", ".psd1"],
    method: "powershell-parser-tokens",
    tools: ["pwsh"],
    args: () => [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      POWERSHELL,
    ],
    stdout: true,
  },
  {
    extensions: [".svelte"],
    method: "svelte-client-server-emit",
    bundled: "svelte",
  },
  { extensions: [".astro"], method: "astro-component-emit", bundled: "astro" },
];
const adapters = new Map(
  specs.flatMap((spec) => spec.extensions.map((ext) => [ext, spec])),
);

export function listPolyglotCompilerAdapters() {
  return specs.map(({ extensions, method, tools, bundled }) => ({
    extensions: [...extensions],
    method,
    tools: tools ? [...tools] : [],
    bundled: Boolean(bundled),
  }));
}

function result(spec, status, difference) {
  return {
    applicable: true,
    equivalent: status === "equivalent",
    status,
    difference,
    method: spec.method,
  };
}

// Ignore relative PATH entries and Windows command scripts (no shell).
function inside(root, file) {
  if (!root) return false;
  const relative = path.relative(root, file);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  );
}

async function trustedDirectories(directories, root) {
  const trusted = [];
  for (const directory of directories) {
    if (!path.isAbsolute(directory)) continue;
    try {
      const real = await fs.realpath(directory);
      if (!inside(root, directory) && !inside(root, real))
        trusted.push(directory);
    } catch {}
  }
  return trusted;
}

async function findTool(names, directories, root) {
  for (const name of names) {
    for (const directory of directories) {
      if (!path.isAbsolute(directory)) continue;
      const file = path.join(
        directory,
        name + (process.platform === "win32" ? ".exe" : ""),
      );
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile()) continue;
        if (inside(root, await fs.realpath(file))) continue;
        await fs.access(file, constants.X_OK);
        return file;
      } catch {}
    }
  }
  return undefined;
}

// Rustup's launcher may download toolchains. Use an installed rustc directly
// when the PATH entry is a copy, hard link or symlink of rustup.
async function installedRustCompiler(executable, root) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const rustup = path.join(path.dirname(executable), "rustup" + suffix);
  let shim =
    path.basename(await fs.realpath(executable)).toLowerCase() ===
    "rustup" + suffix;
  try {
    const [a, b] = await Promise.all([fs.stat(executable), fs.stat(rustup)]);
    shim ||= a.ino === b.ino && a.dev === b.dev;
    // Rustup also supports copying the shim, which has identical bytes.
    if (!shim && a.size === b.size && a.size <= MAX_OUTPUT) {
      const [x, y] = await Promise.all([
        fs.readFile(executable),
        fs.readFile(rustup),
      ]);
      shim = x.equals(y);
    }
  } catch {}
  if (!shim) return executable;
  const home = process.env.RUSTUP_HOME || path.join(os.homedir(), ".rustup");
  if (!path.isAbsolute(home) || inside(root, home)) return undefined;
  try {
    const toolchains = path.join(home, "toolchains");
    const names = (await fs.readdir(toolchains)).sort();
    const settings = await fs
      .readFile(path.join(home, "settings.toml"), "utf8")
      .catch(() => "");
    const preferred = settings.match(
      /^default_toolchain\s*=\s*"([^"\n]+)"/m,
    )?.[1];
    const ordered = [
      ...new Set([
        preferred,
        ...names.filter((name) => name.startsWith("stable-")),
        ...names,
      ]),
    ];
    for (const name of ordered) {
      if (!name || !names.includes(name)) continue;
      const compiler = path.join(toolchains, name, "bin", "rustc" + suffix);
      try {
        if (inside(root, await fs.realpath(compiler))) continue;
        await fs.access(compiler, constants.X_OK);
        return compiler;
      } catch {}
    }
  } catch {}
  return undefined;
}

async function outputDigest(directory) {
  const digest = createHash("sha256");
  let size = 0;
  let files = 0;
  async function visit(dir) {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) {
        const stat = await fs.stat(file);
        size += stat.size;
        if (++files > 1024 || size > MAX_OUTPUT)
          throw new Error("Compiler output limit exceeded.");
        digest.update(
          JSON.stringify([
            path.relative(directory, file).split(path.sep).join("/"),
            stat.size,
          ]),
        );
        digest.update(await fs.readFile(file));
      } else throw new Error("Compiler produced a non-regular output.");
    }
  }
  await visit(directory);
  if (!files) throw new Error("Compiler produced no output.");
  return digest.digest("hex");
}

function compilerEnvironment(directory, input, directories) {
  return {
    PATH: directories.filter((d) => path.isAbsolute(d)).join(path.delimiter),
    ...(process.platform === "win32"
      ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR }
      : {}),
    HOME: directory,
    USERPROFILE: directory,
    TMPDIR: directory,
    TMP: directory,
    TEMP: directory,
    LANG: "C",
    LC_ALL: "C",
    TZ: "UTC",
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOSUMDB: "off",
    GOENV: "off",
    GOCACHE: path.join(directory, "go-cache"),
    DART_SUPPRESS_ANALYTICS: "true",
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_CLI_HOME: directory,
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1",
    DOTNET_NOLOGO: "1",
    DOTNET_MULTILEVEL_LOOKUP: "0",
    POWERSHELL_TELEMETRY_OPTOUT: "1",
    CLEANSER_INPUT: input,
  };
}

async function compareExternal(
  spec,
  original,
  formatted,
  fileName,
  directories,
  root,
) {
  let executable = await findTool(spec.tools, directories, root);
  if (executable && spec.rust)
    executable = await installedRustCompiler(executable, root);
  if (!executable)
    return result(
      spec,
      "unavailable",
      "Required local tool: " + spec.tools.join(" or "),
    );
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "cleanser-compiler-"),
  );
  let phase = "original";
  try {
    const sourceDir = path.join(directory, "source");
    const output = path.join(directory, "output");
    const empty = path.join(directory, "empty");
    await fs.mkdir(sourceDir);
    await fs.mkdir(empty);
    const input = path.join(sourceDir, path.basename(fileName));
    const env = compilerEnvironment(directory, input, directories);
    const options = {
      cwd: directory,
      env,
      timeout: TIMEOUT,
      maxBuffer: MAX_OUTPUT,
      encoding: "buffer",
      windowsHide: true,
    };
    const tool = path.basename(executable).replace(/\.exe$/i, "");
    let sdk;
    let phpExtension = false;
    if (spec.dotnet && tool === "dotnet") {
      try {
        const { stdout } = await execute(executable, ["--list-sdks"], options);
        sdk = await findDotnetCompiler(stdout.toString(), root);
      } catch {}
      if (!sdk)
        return result(
          spec,
          "unavailable",
          "The installed .NET SDK has no usable Roslyn compiler and reference pack.",
        );
    }
    if (spec.php) {
      const probe = async (extra) => {
        try {
          const { stdout } = await execute(
            executable,
            [
              "-n",
              "-d",
              "display_errors=stderr",
              ...extra,
              "-r",
              "echo function_exists('token_get_all') ? 'yes' : 'no';",
            ],
            options,
          );
          return stdout.toString().trim() === "yes";
        } catch {
          return false;
        }
      };
      if (!(await probe([]))) {
        phpExtension = await probe(["-d", "extension=tokenizer"]);
        if (!phpExtension)
          return result(
            spec,
            "unavailable",
            "PHP tokenizer extension is not installed.",
          );
      }
    }
    if (spec.java && tool === "java") {
      try {
        const { stdout } = await execute(
          executable,
          ["--list-modules"],
          options,
        );
        if (!/^jdk\.compiler(?:@|$)/m.test(stdout.toString()))
          throw new Error();
      } catch {
        return result(
          spec,
          "unavailable",
          "Java installation does not contain the JDK compiler module.",
        );
      }
    }
    if (spec.go) {
      try {
        const { stdout } = await execute(
          executable,
          ["env", "GOVERSION"],
          options,
        );
        if (!/^go\d/.test(stdout.toString().trim())) throw new Error();
      } catch {
        return result(
          spec,
          "unavailable",
          "The go executable is not a usable Go compiler.",
        );
      }
    }
    async function compile(source) {
      await fs.rm(output, { recursive: true, force: true });
      await fs.mkdir(output);
      await fs.writeFile(input, source, "utf8");
      const { stdout } = await execute(
        executable,
        spec.args({ input, output, empty, tool, sdk, phpExtension }),
        options,
      );
      if (!spec.stdout) return outputDigest(output);
      if (!stdout.length) throw new Error("Compiler produced no output.");
      return createHash("sha256").update(stdout).digest("hex");
    }
    const before = await compile(original);
    phase = "formatted";
    const after = await compile(formatted);
    return result(
      spec,
      before === after ? "equivalent" : "mismatch",
      before === after ? undefined : "Compiler or parser output differs.",
    );
  } catch (error) {
    const message =
      error.killed && error.signal === "SIGTERM"
        ? "Compiler timed out after " + TIMEOUT / 1000 + " seconds."
        : (
            error.stderr?.toString().trim() ||
            error.stdout?.toString().trim() ||
            error.message ||
            String(error)
          ).slice(0, 2000);
    const failed = result(
      spec,
      "error",
      "Compiler comparison failed: " +
        message.split(directory).join("<temporary directory>"),
    );
    if (
      ["c-assembly", "cpp-assembly", "rust-llvm-ir", "go-object"].includes(
        spec.method,
      )
    ) {
      failed.phase = phase;
      const input = path.join(directory, "source", path.basename(fileName));
      const rows = message
        .replaceAll(input, "<input>")
        .replaceAll(input.split(path.sep).join("/"), "<input>")
        .split(/\r?\n/);
      for (const row of rows) {
        const location =
          /^(?:\s*-->\s*)?<input>:(\d+):(\d+)(?::\s*(.*))?$/.exec(row);
        if (
          !location ||
          (location[3] && /^(?:note|warning):/.test(location[3]))
        )
          continue;
        const detail =
          location[3] ||
          rows.find((line) => line.startsWith("error")) ||
          "Compiler rejected the input.";
        failed.diagnostic = {
          line: Number(location[1]),
          column: Number(location[2]),
          message: detail.slice(0, 500),
        };
        break;
      }
    }
    return failed;
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function compareBundled(spec, original, formatted, fileName, serialize) {
  const filename = path.basename(fileName);
  async function compile(source) {
    if (spec.bundled === "svelte") {
      const { compile } = await import("svelte/compiler");
      return JSON.stringify(
        ["client", "server"].map((generate) => {
          const emitted = compile(source, { filename, generate, dev: false });
          return [
            serialize(emitted.js.code, "output.js"),
            emitted.css?.code ?? null,
          ];
        }),
      );
    }
    if (spec.bundled === "astro") {
      const { transform } = await import("@astrojs/compiler");
      const output = await transform(source, { filename });
      if (
        output.diagnostics?.some((d) => d.severity === 1) ||
        output.styleError?.length
      )
        throw new Error("Astro compiler reported an error.");
      return JSON.stringify([
        serialize(output.code, "output.tsx"),
        output.css,
        output.scripts.map(({ map, ...script }) => script),
        output.hydratedComponents,
        output.clientOnlyComponents,
        output.serverComponents,
        output.containsHead,
        output.propagation,
      ]);
    }
    // The shell grammar exposes a canonical printer, not a bytecode compiler.
    const prettier = await import("prettier");
    const plugin = await import("prettier-plugin-sh");
    const extension = path.extname(filename).toLowerCase();
    const variant =
      extension === ".zsh"
        ? 16
        : extension === ".ksh"
          ? 4
          : extension === ".bats"
            ? 8
            : /^#![^\n]*\b(?:dash|sh)\b/.test(source) &&
                !/^#![^\n]*\bbash\b/.test(source)
              ? 2
              : 1;
    return prettier.format(source, {
      parser: "sh",
      plugins: [plugin],
      filepath: filename,
      variant,
      simplify: false,
      keepComments: true,
    });
  }
  try {
    const before = await compile(original);
    const after = await compile(formatted);
    return result(
      spec,
      before === after ? "equivalent" : "mismatch",
      before === after ? undefined : "Compiler or parser output differs.",
    );
  } catch (error) {
    return result(
      spec,
      "error",
      "Compiler comparison failed: " + error.message,
    );
  }
}

export async function comparePolyglotCompilerOutput(
  original,
  formatted,
  fileName,
  serialize,
  {
    toolDirectories = (process.env.PATH ?? "").split(path.delimiter),
    projectRoot,
  } = {},
) {
  const spec = adapters.get(path.extname(fileName).toLowerCase());
  if (!spec)
    return { applicable: false, equivalent: true, method: "not-applicable" };
  if (typeof original !== "string" || typeof formatted !== "string")
    throw new TypeError("Compiler comparison inputs must be strings.");
  if ([original, formatted].some((s) => Buffer.byteLength(s) > MAX_SOURCE))
    return result(spec, "error", "Compiler comparison source exceeds 2 MiB.");
  if (spec.bundled)
    return compareBundled(spec, original, formatted, fileName, serialize);
  const root = projectRoot ? await fs.realpath(projectRoot) : undefined;
  const directories = await trustedDirectories(toolDirectories, root);
  return compareExternal(
    spec,
    original,
    formatted,
    fileName,
    directories,
    root,
  );
}
