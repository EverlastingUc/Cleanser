# Step 6 — Import & Dependency Management

## Scope

Step 6 strengthens the existing import diagnostics with one narrowly scoped source transformation. The change is opt-in through the existing safe quick-fix mechanism; analysis itself remains read-only.

## Duplicate named-import merge

Cleanser can merge two adjacent import declarations when all of these conditions hold:

- Both declarations import named bindings from the exact same module specifier.
- Neither declaration includes a default binding, namespace binding, import attributes, or legacy assertion.
- Both declarations use the same declaration-level `import type` mode.
- The imports are adjacent top-level statements with whitespace only between them.
- No comments occur across the replacement range.
- No imported local binding name collides.

The fix preserves each named import specifier, including aliases and per-specifier type modifiers, and preserves whether the first declaration ends in a semicolon.

## Deliberate non-transformations

Cleanser does not automatically merge side-effect imports, default imports, namespace imports, mixed import modes, non-adjacent imports, imports with comments or attributes, or declarations with binding collisions. These cases remain diagnostics for human review.

Unused-import removal, import path normalization, and relative-extension normalization remain report-only. They can change side effects, module resolution, or runtime behavior and are not safe to infer from syntax alone.

## Unused dependency candidates

The read-only audit checks direct dependencies in the root manifest. It recognizes static JS/TS imports, re-exports, literal dynamic imports, CommonJS calls, type imports, literal concatenation and resolution calls. Peer contracts and ambient `@types` packages are protected. Script commands are matched against package names, npm lockfile and installed executable aliases, and nested workspace binaries. Nested declarations are possible shared use. The audit never runs commands or removes packages.

A literal package prefix before a dynamic subpath can protect a dependency. The audit also considers earlier local `const` declarations with direct or conditional package names. It tracks up to 16 possible names per identifier within a file. Shadowed names can hide unused dependencies. Dynamic calls still produce uncertainty findings. A relative literal `new URL("./worker.js", import.meta.url)` protects a matching project module without opening any URL.

Other evidence includes shell scripts, GitHub workflows, CSS and component references, package settings, and common TypeScript, ESLint, Babel, Prettier, Vite, Jest and related configuration files. Plugin and preset shorthand can match conservatively. Stale metadata, comments and unrelated nested projects can hide unused packages. Symlinked installed manifests are ignored.

Source and supplemental metadata each have a 10,000-file and 32 MB read budget with a 2 MB per-file limit. Incomplete source scans produce a warning about missing evidence. Review candidates include uncertainty about generated or external uses. A separate finding points to the first detected dynamic call and counts all such calls. Dynamic shell expressions and skipped configuration reads are summarized when candidates exist.

## Package roots and review candidates

Each package directory owns the modules below it until another manifest takes over. The audit walks static import, re-export and literal load edges from resolvable `main`, `module`, `browser`, `bin`, types and export paths. Every script is considered independently, so cycles in `npm run` chains terminate. Supported commands include direct Node.js, tsx, ts-node, Bun and Deno invocations, literal shell `-c` wrappers and simple environment assignments. No scripts are run. Unresolved roots or wildcard exports suppress candidates in that package.

Tests, common generated paths, Next.js pages and app entry files, routes, framework entry names and their static dependencies are protected. Candidates include the package directory and a confidence label. Dynamic loads, unresolved edges and incomplete metadata reduce confidence. Static reachability cannot cover every runtime loader or framework. Review each result manually.

## Test discovery and configuration

The audit recognizes common Node test paths, test and spec suffixes, and literal Jest, Vitest and Mocha patterns. Simple globs may use one extension list such as `*.{js,ts}`. Dynamic test settings and exclusion lists are outside this discovery model. Calls to imported helpers, runner aliases, suites, computed registration and side-effect imports can register tests, so their presence suppresses an empty-test suggestion. The audit does not execute test suites.

Simple TypeScript, JavaScript, ESLint, Babel and supported build configuration files are reviewed within their directory. Project references, inherited settings, installed tools, scripts, framework markers, shared settings and nested package declarations can suppress a finding. Executable configurations are never run. Missing evidence can hide candidates. These reviews never delete or rewrite files.
