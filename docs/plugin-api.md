# Custom rules and plugins

Cleanser exposes a public JavaScript and TypeScript API at `cleanser/plugin-api`. Use it when a project needs additional source checks that are specific to its conventions.

The API validates rule and plugin descriptors, freezes the resulting definitions, runs rules against source text, validates finding ranges, and returns deterministic findings. Plugins can run in the CLI through the explicit `--trust-plugin=MODULE` option. Cleanser does not discover or execute plugins automatically.

## Runnable example

From the Cleanser repository root, run:

```sh
node ./examples/plugin-api/run.mjs
```

The example defines a `team-style` plugin with two TypeScript AST rules: one detects debugger statements and one detects direct `console.log`, `console.warn`, or `console.error` calls. It checks the plugin's declared dependency against the repository manifest, then runs the plugin on an in-memory source string.

The same module can be imported by another JavaScript project:

```js
import { getMissingPluginDependencies, runPlugin } from "cleanser/plugin-api";
import { teamStyle } from "./team-style.mjs";

const missing = getMissingPluginDependencies(teamStyle, packageJson);
if (missing.length > 0) {
  throw new Error("Missing plugin dependencies: " + missing.join(", "));
}

const findings = runPlugin(teamStyle, {
  source: "function run() { debugger; }",
  filePath: "src/example.js",
});
```

The `packageJson` argument must be the parsed manifest for the project being checked.

## Define a rule

A rule has a stable ID, a human-readable description, an optional severity, and a `check` function:

```js
import { defineRule } from "cleanser/plugin-api";

const noTodo = defineRule({
  id: "no-todo",
  description: "Flag TODO markers for review.",
  severity: "warning",
  check(source, context) {
    const start = source.indexOf("TODO");
    return start < 0
      ? []
      : [
          {
            start,
            end: start + "TODO".length,
            message: "Remove or track this TODO.",
          },
        ];
  },
});
```

Rule IDs use lowercase letters, digits, and hyphens, and must start with a letter. Severity is one of `error`, `warning`, or `info`; the default is `warning`.

The `check(source, context)` callback receives the complete source string and a frozen context containing the project-relative `filePath`. It returns an array of candidate findings. Each candidate requires a non-empty `message`; `start` and `end` are optional zero-based JavaScript string offsets, with `end` exclusive. When omitted, `start` defaults to the beginning of the file and `end` defaults to `start`. Offsets must be safe integers within the source string.

Cleanser converts those offsets into one-based line and column locations and adds the rule ID, severity, and file path. The resulting ID has the form `custom/<plugin-name>/<rule-id>`. Findings are sorted by source offset and stable identifiers.

## Bundle rules into a plugin

`definePlugin` groups one or more validated rules under a lowercase plugin name:

```js
import { definePlugin } from "cleanser/plugin-api";

const teamPlugin = definePlugin({
  name: "team-style",
  dependencies: ["typescript"],
  rules: [noTodo],
});
```

Plugin names use lowercase letters, digits, and hyphens, and must start with a letter. Rule IDs must be unique within a plugin. The optional `dependencies` array contains unique npm package names; it does not install them.

## Check plugin dependencies

`getMissingPluginDependencies(plugin, packageJson)` returns plugin dependency names not present in any of these manifest sections:

- `dependencies`
- `devDependencies`
- `peerDependencies`
- `optionalDependencies`

It compares package names only. It does not check version ranges, resolve compatibility, inspect lockfiles, or install packages. The consuming project remains responsible for choosing compatible versions and installing them with its package manager.

## Execute a plugin explicitly

Call `runPlugin(plugin, { source, filePath })` with source text and a project-relative path. It returns an array of findings and does not change the supplied source string.

To register a reviewed default-export module for one invocation, use `cleanser analyze --trust-plugin=tools/team.mjs --format=ndjson`. The module path must point to a regular project file. The module executes when imported, before descriptor checks. The CLI validates the exported descriptor and checks dependencies against the project manifest and Node resolution before running rules on included JS/TS sources. Never pass an untrusted module. No modules are loaded automatically.

## Trust and safety

**Plugin callbacks execute as ordinary JavaScript in the host Node.js process. They are not sandboxed.** A custom rule can access the filesystem, environment, processes, or network if the code grants itself those capabilities. The API's validation protects descriptor and finding shape; it does not restrict what callback code can do.

Only import plugins whose source and dependencies you trust. Keep rule callbacks deterministic, avoid side effects, and treat source code as input rather than something to rewrite. Cleanser itself does not install declared plugin dependencies or upload source to a service.

## TypeScript and compatibility

Run `cleanser api-docs` to generate a Markdown reference from the exported declarations. The package exports declarations for `cleanser/plugin-api`. The repository's `tests/plugin-api.types.ts` is compiled with strict TypeScript checks, and `examples/plugin-api/team-style.mjs` demonstrates the runtime API.

The offline [HTML API reference](api/index.html) covers both public declaration modules. Run `npm run docs:api` to regenerate the HTML and Markdown references, and `npm run docs:api:check` to detect stale output.

Plugin authors should declare their own Cleanser compatibility range in their package metadata and test against the versions they support. Use the explicit API major version and exact dependency pins described below; unsupported major versions are rejected.

## Versioned extension SDK and dependency pins

Explicitly trusted modules can declare `apiVersion: 1`, an exact extension
`version` and `dependencyVersions` mapping declared npm package names to exact
installed versions. The API rejects incompatible major versions, invalid pins
and duplicate registry identities. Dependency checks verify project
declarations and installed resolution without installing packages.

```sh
cleanser extension scaffold plugin example
cleanser extension list
cleanser extension inspect .cleanser-extensions/example.cleanser-extension.json
cleanser extension seal .cleanser-extensions/example.cleanser-extension.json
cleanser analyze --trust-plugin=.cleanser-extensions/example.cleanser-extension.json
```

The manifest includes kind, API version, entry, version, dependencies, exact
pins and a SHA-256 entry digest. Listing/inspection/sealing read data only.
Manifest mode checks the digest and dependencies before importing code, then
checks the module metadata agrees with the manifest. Re-seal after reviewing
edits. A digest is not a signature. Raw explicitly trusted JavaScript modules
remain supported; their dependency metadata is available only after import.

Only invoke trusted code. Manifest validation and registry identity checks
are not sandboxing, and trusted modules can use normal process permissions.
Restart the CLI after editing an extension. Automatic execution of discovered
extensions and dependency installation are deliberately disabled.
