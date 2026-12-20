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

Other evidence includes shell scripts, GitHub workflows, CSS and component references, package settings, and common TypeScript, ESLint, Babel, Prettier, Vite, Jest and related configuration files. Plugin and preset shorthand can match conservatively. Stale metadata, comments and unrelated nested projects can hide unused packages. Symlinked installed manifests are ignored.

Source and supplemental metadata each have a 10,000-file and 32 MB read budget with a 2 MB per-file limit. Incomplete source scans produce a warning about missing evidence. Review candidates include uncertainty about generated or external uses. A separate finding points to the first detected dynamic call and counts all such calls. Dynamic shell expressions and skipped configuration reads are summarized when candidates exist.

## Package-script roots in the unused-module audit

The project audit treats a local JavaScript or TypeScript file as an additional root when a package script invokes it directly through `node`, `nodejs`, `tsx`, `ts-node`, `bun`, or `deno run`. Simple command chaining, quoted relative paths, leading environment assignments, and inline runtime flags are recognized. Shell wrappers, nested `npm run` commands, variable expansion, and dynamically constructed commands are not evaluated. The resulting unused-module findings remain informational and never delete files.

## Verification

Dedicated regression assertions cover a valid named-import merge, binding-collision rejection, and comment-preservation rejection. Consult the repository Actions history for results on a specific revision.
