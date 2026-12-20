# Cleanser release roadmap

This is the single release roadmap. The feature catalogue defines feature scope and the verification register records evidence. PHASES.md retains historical development notes. Update this roadmap when a catalogue entry changes status.

## Baseline

The catalogue currently contains 337 canonical features and four duplicate entries. Of the canonical features, 215 are labelled Implemented and 122 Partial. These labels do not establish independent runtime verification. All 122 partial entries are listed below.

## Release completion criteria

1. Resolve each listed feature against its documented scope and record source and test evidence in `FEATURE-VERIFICATION.json`. Retain Partial when any required behavior is missing.
2. Verify existing Implemented entries with positive, negative and edge-case evidence. Record unsupported behavior and retain a traceable result for each feature.
3. Run the full test, formatting, type, coverage, dependency audit and VS Code packaging checks. Require successful CI on supported Node.js versions across Linux, macOS and Windows.
4. Exercise installation, CLI and editor workflows on representative projects. Verify recovery, permissions, privacy and performance against documented limits.
5. Reconcile the catalogue and evidence register, then run `npm run roadmap:release`. Publish a stable release only after the release criteria and the feature gates pass.

## Workstreams

Workstreams follow dependency order where practical. Each item inherits its workstream gate and the scope recorded beside it. A passing test suite alone does not close a feature.

### A. Analysis and optimization

**Completion gate.** Document rule semantics and supported syntax; add positive, negative and edge fixtures for each rule. Resolve symbol identity, side effects, evaluation order and type narrowing before offering fixes. Add bounded reachability and duplicate analysis with explicit limits. Verify idempotence and comment preservation for every edit.

- #29 **Duplicate code detection**. AST fingerprints detect exact and alpha-renamed function-body duplicates within and across project files. An opt-in, bounded statement-similarity heuristic also reports near duplicates; it can omit matches and does not prove equivalence.
- #30 **Dead code detection**. The analyzer reports unused local bindings and compiler-proven unreachable statements. Whole-file reachability and cross-module dead-code removal are not implemented.
- #35 **Redundant statements detection**. Detects final bare returns and standalone pure array or object literal expressions. VS Code can remove only comment-free pure literal statements; broader redundant-statement analysis is not implemented.
- #36 **Redundant conditions detection**. The analyzer detects constant conditions and repeated stable conditions in else-if chains; broader logical-equivalence analysis is not implemented.
- #40 **Unnecessary type declarations detection**. The analyzer reports redundant primitive annotations on mutable variables initialized from simple numeric, string, boolean, and bigint literals. Public API intent, contextual typing, const literal widening, and non-literal initializers are preserved; no annotations are removed automatically.
- #43 **Template literal conversion**. The analyzer suggests template literals for TypeScript-confirmed string concatenations containing only primitive typed operands. VS Code offers a fix when every concatenation operand is a primitive literal; other suggestions remain review-only.
- #44 **Optional chaining conversion**. The analyzer suggests optional chaining for nullish comparisons against null around property or element access on the same local variable. Broader control-flow guard forms are not covered, and no source is rewritten.
- #45 **Nullish coalescing conversion**. The analyzer suggests ?? for loose null checks whose retained branch reads the same local variable. This avoids truthiness changes; strict equality patterns and non-local expressions are not covered, and no source is rewritten.
- #46 **Boolean expression simplification**. The analyzer identifies boolean true/false ternaries and VS Code can apply a comment-free boolean-preserving fix; broader boolean algebra simplification is not implemented.
- #48 **Nested condition simplification**. The analyzer reports repeated stable conditions in an else-if chain as a review suggestion. General nested-condition rewriting is not performed.
- #50 **Duplicate condition elimination**. The analyzer reports repeated stable conditions in else-if chains. VS Code can remove a directly repeated, comment-free else-if branch while retaining its final else branch; broader branch rewriting is not covered.
- #51 **Unnecessary type assertion detection**. The analyzer reports TypeScript as/type assertions and non-null assertions when the compiler reports the same display type before and after. Broader type-flow analysis and automatic removal are not implemented.
- #52 **Redundant parentheses removal**. The analyzer reports redundant parentheses only around atomic identifiers and literals. It preserves grouped expressions and string literals used as expression statements because those may form directive prologues; no source is rewritten.
- #53 **Simplification of mathematical expressions**. The analyzer identifies constant literal expressions but does not rewrite algebraic identities or perform numeric simplification.
- #54 **Constant expression evaluation**. The analyzer reports literal-only arithmetic, comparisons, short-circuit logical and conditional expressions with their compile-time result without rewriting code. It does not fold variables, enums, macros, or project-specific constants.
- #55 **Safe string concatenation simplification**. The analyzer suggests template literals only when concatenation operands have primitive types. VS Code offers a fix for literal-only concatenations, preserving grouped constant expressions; identifier operands remain review-only.
- #56 **Redundant array operation detection**. Reports an identity-map candidate when its callback returns the same parameter; keeps findings informational because map still creates a new array.
- #57 **Unnecessary object property detection**. The analyzer suggests shorthand for matching identifier keys and values, excluding **proto**. VS Code offers a quick fix when no comment separates the key and value.
- #58 **Unnecessary spread operation detection**. The analyzer flags empty array/object literal spreads as review suggestions. VS Code removes a comment-free empty spread when it is the only array element or object property; other spread redundancy cases are not analyzed.
- #61 **Automatic import sorting**. The analyzer reports consecutive type-only imports out of lexical order, and VS Code offers a quick fix for comment-free runs. Value and side-effect imports are never reordered.
- #62 **Import grouping**. Reports missing blank lines at top-level import boundaries across built-in, package, alias, and relative groups. VS Code offers a comment-free fix that inserts a blank line without changing import order.
- #63 **Duplicate import merging**. The analyzer reports duplicate module imports. A conservative quick fix merges adjacent, comment-free named imports from the same module when import modes match and local bindings do not collide; default, namespace, side-effect, attributed, non-adjacent, and collision cases remain review-only.
- #64 **Unused import removal**. The analyzer detects unused imports with compiler symbols; automatic removal is not implemented.
- #65 **Import path normalization**. Flags relative paths with interior dot or empty segments for review; resolver and symlink behavior prevent automatic normalization.
- #66 **Relative import consistency**. Reports mixed extensionful and extensionless relative import styles in one file; leaves paths unchanged because TypeScript resolution may depend on them.

### B. Symbols and control flow

**Completion gate.** Resolve static calls across included modules, including aliases and destructured bindings. Test shadowing, var hoisting, closures, loop scopes and reference locations. Verify graph edges for branches, labeled transfers, exceptions and finally. Document unresolved dynamic calls and lifetime approximations.

- #101 **Function relationship mapping**. The symbols command resolves static JS/TS calls across included files, including aliased imports. Unresolved and dynamic targets remain unknown. The Mermaid renderer still uses intra-file calls.
- #105 **Call graph generation**. The symbols command resolves static JS/TS calls across included files, including aliased imports. Unresolved and dynamic targets remain unknown. The Mermaid renderer still uses intra-file calls.
- #106 **Control flow graph generation**. The metrics graph builds deterministic JavaScript and TypeScript nodes and edges for branches, loops, switch cases, returns, throws, and basic try/catch flow; exceptions and some labeled transfers remain approximate.
- #107 **Data flow analysis**. The TypeScript checker tracks local symbol reads and writes for unused-binding and prefer-const findings. Full interprocedural data-flow graphs are not generated.
- #108 **Variable scope analysis**. The symbols command reports lexical scopes, shadowed bindings and last same-file reference lines by compiler symbol identity. Destructured bindings, implicit scopes and runtime lifetimes need broader coverage.
- #109 **Variable lifetime analysis**. The symbols command reports lexical scopes, shadowed bindings and last same-file reference lines by compiler symbol identity. Destructured bindings, implicit scopes and runtime lifetimes need broader coverage.

### C. Project cleanup and documentation analysis

**Completion gate.** Test package scripts, configuration-driven entry points and generated assets with explicit uncertainty. Provide preview, approval and rollback for cleanup candidates. Validate supported JSDoc forms and local Markdown links, headings and coverage against fixtures. Keep remote link checks explicit and network access opt-in.

- #70 **Unused package detection**. The audit reports candidate direct dependencies absent from scanned JS/TS imports and recognized package-script executables. Config-driven, generated, and dynamic references can be missed, so the result is informational.
- #113 **Unused file detection**. Audit reports JavaScript/TypeScript modules unreachable from resolvable package metadata entrypoints and supported direct package-script commands (node, nodejs, tsx, ts-node, bun, deno run). Shell wrappers, npm-script recursion, dynamic commands, framework conventions, and non-JS assets are not inferred, so findings remain informational candidates only.
- #116 **Orphaned configuration detection**. Read-only audit reports root tsconfig.json or jsconfig.json as informational candidates only when matching sources, recognized TypeScript tools, and (for TypeScript) project references are absent. Editor-only, generated, and external-tool usage cannot be inferred.
- #121 **Unused test file detection**. The read-only audit reports JS/TS files named _.test._, _.spec._, or under **tests** when no common test or suite call is present. Dynamic test registration and other language runners are not detected.
- #125 **Workspace cleanup**. Audit lists cleanup candidates without deleting them; interactive cleanup and approval are not implemented.
- #126 **Missing documentation detection**. JSDoc coverage checks exported functions, classes, interfaces, type aliases, enums, and variables; other declaration forms and languages remain outside scope.
- #130 **Invalid JSDoc detection**. Public function JSDoc checks flag duplicate @param tags and names that do not match parameters; coverage also reports missing descriptions, parameter tags, and return tags. Other invalid-tag and declaration forms are not validated.
- #135 **Commented-out code detection**. Conservative syntax-shaped comment patterns flag likely disabled code; this heuristic can miss or misclassify prose.
- #136 **Documentation link validation**. Local Markdown inline and reference links (including images and unused reference definitions) are checked offline, with escaped delimiters, percent-encoded paths and fragments, and project-boundary checks. Remote URLs are not requested or validated; heading anchors use the existing scanned Markdown heading model.
- #139 **Markdown heading consistency**. ATX and Setext headings are checked for level jumps; generated heading semantics are not fully modeled.
- #140 **Documentation coverage reporting**. Project audit reports Markdown document, heading and local-link counts, plus distinct linked and unlinked documents. These counts describe link structure rather than content quality.

### D. Recovery, policy and testing

**Completion gate.** Exercise interrupted multi-file writes, stale snapshots, corrupted history and recovery after process termination. Validate approval policy on every write entry point. Test TypeScript project references and compiler comparison limits. Provide a reproducible regression baseline runner. Define and test any aggressive mode before enabling it.

- #146 **Automatic snapshots**. Successful write runs save versioned original and formatted snapshots with per-file SHA-256 checksums under .cleanser-history; read-only checks do not create history.
- #158 **Type checking integration**. The read-only typecheck command uses the TypeScript project config, reports deterministic compiler diagnostics, forces noEmit, and supports JSON output. Project-reference build orchestration and non-TypeScript compiler integrations are not implemented.
- #159 **Compiler output comparison**. Optional verify --compiler compares TypeScript-emitted JavaScript syntax trees for JS/TS files without running code; it does not resolve project dependencies or run a full compiler build.
- #162 **Regression test execution**. Regression cases run with npm test, but no separate baseline or historical snapshot regression runner is provided.
- #175 **Per-rule approval**. Optional inherited rule_approvals gates quick-fix plans for CLI, VS Code and LSP. Unlisted rules cannot edit under an active policy. Diagnostics remain available.
- #186 **Crash recovery**. Atomic replacement prevents partially written individual files, original backups remain available, and a process crash leaves an explicit lock file; automatic transaction journal replay is not implemented.
- #190 **Safe mode and aggressive mode**. Partial: safe mode is enforced and aggressive mode is explicitly rejected.

### E. Language formatting and analysis

**Completion gate.** For each language, specify formatting, syntax, semantic and dialect coverage. Add valid, invalid, idempotence and semantic-preservation fixtures. Integrate a maintained local formatter or parser for missing formatting and analysis capabilities. Reject unsupported syntax safely and document any external tooling requirements.

- #195 **Python**. Python has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #196 **C**. C has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #197 **C++**. C++ has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #198 **Rust**. Rust has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #199 **Java**. Java has bundled formatting plus offline syntax diagnostics, declarations and literal-condition checks. General type-aware analysis remains open.
- #200 **C#**. C# has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #201 **Go**. Go has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #202 **PHP**. PHP has bundled formatting plus offline syntax diagnostics, declarations and literal-condition checks. General type-aware analysis remains open.
- #203 **Ruby**. Ruby has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #204 **Swift**. Swift has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #205 **Kotlin**. Kotlin has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #206 **Dart**. Dart has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #207 **Lua**. Lua has offline syntax diagnostics, named declaration extraction, literal-condition checks and verified trailing whitespace cleanup. General formatting and type-aware semantic analysis remain open.
- #214 **TOML**. Offline TOML formatting is bundled; semantic TOML analysis is not provided.
- #215 **XML**. Offline XML and SVG formatting is bundled; semantic XML analysis is not provided.
- #217 **SQL**. Offline SQL formatting is bundled and write safety uses a default MySQL AST plus exact token preservation; unsupported dialects are safely refused. Database-schema analysis is not provided.
- #218 **Shell scripts**. Offline Bash, Zsh, KornShell, and Bats formatting is bundled; shell execution and semantic analysis are not performed.
- #219 **PowerShell**. Offline PowerShell formatting is bundled with alias rewriting and key sorting disabled; semantic analysis is not provided.
- #221 **Svelte**. Offline Svelte formatting is bundled; framework-specific semantic analysis is not provided.
- #222 **Astro**. Offline Astro formatting is bundled; framework-specific semantic analysis is not provided.

### F. Framework and build intelligence

**Completion gate.** Implement framework-specific project inspection for each listed ecosystem using manifests and relevant source/configuration files. Test positive and negative projects, mixed workspaces and conflicting evidence. Report confidence and evidence without executing project code.

- #223 **React analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #224 **Next.js project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #225 **Vue project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #226 **Angular project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #227 **Svelte project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #228 **Node.js project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #229 **Express project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #230 **NestJS project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #231 **Django project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #232 **Flask project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #233 **Laravel project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #234 **Spring project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #235 **.NET project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #236 **Cargo project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #237 **Go module analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.
- #238 **CMake project analysis**. Project audit detects framework or build metadata from manifests and marker files only; framework-specific source analysis is not implemented.

### G. Configuration and CLI

**Completion gate.** Test versioned configuration migration and rollback, actionable diagnostics, supported EditorConfig behavior and shared configuration resolution. Add explicit config editing with validation. Verify interactive terminal behavior with non-TTY input and cancellation. Document distribution and terminal UI boundaries.

- #250 **Configuration migration**. config migrate converts between .cleanser.clns YAML and .cleanser.json while preserving validated settings and rolling back on validation failure. Schema-version migration is not available.
- #251 **Configuration diagnostics**. Config loading gives actionable schema, inheritance, path and EditorConfig errors; doctor reports the selected config, override count, supported file count and discovered EditorConfig files. Editor integration and automatic repair suggestions remain.
- #253 **EditorConfig integration**. Cleanser reads cascading .editorconfig files and honors root, common glob sections, indentation, line endings, print width and final-newline settings. It does not trim whitespace inside string data; charset conversion and numeric brace ranges are not supported.
- #255 **Shared team configuration**. Projects can safely extend a relative configuration file within the project root and layer local overrides. Remote shared packages and team-wide distribution are not implemented.
- #268 **config command**. config prints effective settings, reads supported scalar keys, and writes validated root overrides for formatting, analysis presets and rule severities. Format migration is available separately; arbitrary configuration editing is unsupported.
- #273 **Interactive terminal UI**. The clean command provides per-file interactive approval and safely declines when input closes. A richer full-screen terminal interface is not included.

### H. Editor and CI integrations

**Completion gate.** Test versioned code actions, explanations, file cleanup and approval enforcement in supported editor clients. Verify CI starter and reporting behavior with permission failures and redaction. Test live publishing only in an authorized test repository. Record client setup and supported integration boundaries.

- #280 **Quick fixes**. VS Code offers safe fixes for object shorthand, redundant atomic parentheses, pure literal statements, empty spreads, boolean ternaries, literal concatenations, repeated else-if branches, import grouping, and consecutive type-only import ordering. The stdio LSP also returns versioned edits for supported safe fixes; other findings remain explanation-only.
- #281 **Code actions**. VS Code exposes safe quick fixes for supported diagnostics and explanation actions for analyzer findings. The stdio LSP exposes quick-fix actions for supported safe diagnostics but does not provide rule-explanation actions.
- #283 **Rule explanations**. The CLI and VS Code diagnostic action share built-in rule descriptions; VS Code uses the current document's effective per-file severity, including for unsaved buffers.
- #285 **File-level cleanup**. VS Code can format a supported current file or apply all current non-overlapping safe analyzer fixes as one undoable edit. Analyzer fixes require the saved JS/TS file to remain unchanged during analysis.
- #290 **JetBrains integration**. JetBrains setup is documented for the built-in or installed LSP Connection Manager using stdio, the Node.js executable, and the Cleanser CLI entry point. There is no vendor-specific Cleanser plugin or automatic installer.
- #291 **Neovim integration**. Neovim 0.11+ setup is documented with vim.lsp.config and vim.lsp.enable, stdio launch, supported filetypes, and Cleanser configuration root markers. There is no Cleanser-specific Neovim plugin.
- #292 **Sublime Text integration**. Sublime Text setup is documented for the LSP package with a JSON LanguageServers.sublime-settings entry and configurable syntax selector. There is no Cleanser-specific Sublime package.
- #294 **GitHub Actions**. This repository has GitHub Actions for tests/releases and a consumer-facing composite action that runs read-only formatting checks and can optionally upload SARIF 2.1.0 findings or publish one bot-managed pull-request report comment. Both publishing options are disabled by default and require the corresponding GitHub write permission; dependency caching and cleanup writes are not included.
- #295 **GitLab CI integration**. The `cleanser ci init gitlab` starter is documented and tested against the generated `.gitlab-ci.yml`: Node.js 22, a test stage, `npm ci`, `npm test`, and read-only `npm run check`. It refuses to overwrite existing files and does not configure a GitLab account or publish reports remotely.
- #296 **Bitbucket pipeline integration**. The `cleanser ci init bitbucket` starter is documented and tested against the generated `bitbucket-pipelines.yml`: Node.js 22, a default step, the Node cache, `npm ci`, `npm test`, and read-only `npm run check`. It refuses to overwrite existing files and does not configure a Bitbucket account or upload reports remotely.
- #297 **Pull request reports**. pr-report --base=REF emits deterministic JSON or Markdown for committed changed paths, formatting debt, and analyzer findings. The consumer action can optionally upsert one github-actions[bot] comment on pull_request events; publishing requires issues: write.
- #298 **Pull request annotations**. The consumer action can opt in to publishing SARIF 2.1.0 findings through github/codeql-action/upload-sarif@v4. It validates the report and normalizes source paths to repository-root-relative URIs for monorepo packages; upload requires security-events: write. It does not post pull-request comments or custom check-run annotations.
- #303 **Automatic issue reporting**. The consumer action can opt into a bot-managed aggregate issue on default-branch pushes. Lifecycle and redaction are tested against a mock GitHub client. Live publication remains unverified.

### I. Performance and workspaces

**Completion gate.** Benchmark small, large and multi-package fixtures with reproducible time and memory measurements. Test changed-file invalidation, cache consistency, bounded scheduling and cancellation. Stream results with backpressure, resolve package-local configuration, and enforce documented resource limits.

- #307 **Incremental scanning**. Partial: analyze, check, clean, report, security, and preview accept --changed; analyzer dependency mapping still scans the project.
- #308 **File caching**. A bounded in-process text cache validates file metadata before serving content and is used by formatting and analysis reads; it is not persisted between runs.
- #310 **Large-project optimization**. Formatting work runs with a bounded four-file concurrency pool and supports file/byte batch caps; analyzer-wide large-project scheduling is not yet implemented.
- #311 **Memory usage optimization**. Formatting concurrency and the bounded diff matrix avoid unbounded per-file diff memory growth; complete streaming and analysis memory profiling are not included.
- #312 **Streaming output**. The CLI emits analysis as backpressure-aware NDJSON after collecting and sorting findings. Project analysis still buffers results.
- #313 **Monorepo support**. Root scans recurse into nested packages and path-based overrides apply per package. Workspace-local configuration and independent package dependency analysis are not resolved.
- #316 **Resource limits**. Clean operations support configurable maximum changed-file and changed-byte limits, with CLI overrides. CPU, memory, and time budgets are not enforced.

### J. Extensibility and delivery

**Completion gate.** Define and test plugin registration, version compatibility, dependency resolution and isolation boundaries. Verify adapter writes and semantic checks. Specify trusted pack distribution and updates. Complete command documentation, examples, API reference and playground deployment requirements with reproducible release checks.

- #329 **Custom rule API**. Explicitly trusted CLI rule modules run through the plugin API with descriptor, dependency declaration and resolution checks. Automatic discovery, version negotiation and sandboxing remain out of scope for this implementation.
- #330 **Plugin API**. Explicitly trusted CLI rule modules run through the plugin API with descriptor, dependency declaration and resolution checks. Automatic discovery, version negotiation and sandboxing remain out of scope for this implementation.
- #331 **Plugin dependency management**. Explicitly trusted CLI rule modules run through the plugin API with descriptor, dependency declaration and resolution checks. Automatic discovery, version negotiation and sandboxing remain out of scope for this implementation.
- #332 **Rule marketplace**. A local versioned catalogue supports listing, inspecting and installing bundled declarative rule packs. Activation uses configuration inheritance. Third-party publishing, remote distribution and automatic updates remain open.
- #333 **Custom language adapters**. Explicitly trusted custom language modules can preview verified single-file diffs. Project-wide custom writes, automatic registration and dependency discovery remain open.
- #335 **Shared rule packs**. A local versioned catalogue supports listing, inspecting and installing bundled declarative rule packs. Activation uses configuration inheritance. Third-party publishing, remote distribution and automatic updates remain open.
- #336 **Public documentation**. The README links documentation for GitHub Actions, GitLab CI, Bitbucket Pipelines, editor LSP clients, custom plugins, and custom language adapters. Comprehensive documentation for every command and a standalone documentation site remain incomplete.
- #337 **Interactive playground**. The playground command serves a loopback-only in-memory formatter for JavaScript, TypeScript, JSX, JSON, CSS, HTML, YAML, and Markdown with a 1 MB request limit; it is not deployed as a public site.
- #338 **Example projects**. examples/javascript and examples/typescript provide minimal runnable source projects with Cleanser config; examples for all supported formatters and integration scenarios remain to be added.
- #339 **API documentation**. The plugin API guide documents the public JavaScript/TypeScript signatures, findings, offsets, dependencies, and trust limitations; JSDoc declarations remain the source reference. A generated standalone API reference site is not included.
- #340 **Extension developer SDK**. Explicitly trusted CLI rule modules run through the plugin API with descriptor, dependency declaration and resolution checks. Automatic discovery, version negotiation and sandboxing remain out of scope for this implementation.

## Verification commands

```sh
npm run roadmap:check
npm test
npm run check
npm run test:coverage
npm audit --audit-level=high
npm run vscode:package
npm run roadmap:release
```

The release command checks catalogue status and roadmap consistency. It cannot establish runtime correctness or replace the evidence review and CI gates above. Packaging creates a VSIX in the working directory.
