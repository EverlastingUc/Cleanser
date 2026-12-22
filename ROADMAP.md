# Cleanser release roadmap

This is the single release roadmap. The feature catalogue defines feature scope and the verification register records evidence. PHASES.md retains historical development notes. Update this roadmap when a catalogue entry changes status.

## Baseline

The catalogue currently contains 337 canonical features and four duplicate entries. Of the canonical features, 304 are labelled Implemented and 33 Partial. These labels do not establish independent runtime verification. All 33 partial entries are listed below. AST Explorer is additional feature #342 and is excluded from these counts.

## Release completion criteria

1. Resolve each listed feature against its documented scope and record source and test evidence in `FEATURE-VERIFICATION.json`. Retain Partial when any required behavior is missing.
2. Verify existing Implemented entries with positive, negative and edge-case evidence. Record unsupported behavior and retain a traceable result for each feature.
3. Run the full test, formatting, type, coverage, dependency audit and VS Code packaging checks. Require successful CI on supported Node.js versions across Linux, macOS and Windows.
4. Exercise installation, CLI and editor workflows on representative projects. Verify recovery, permissions, privacy and performance against documented limits.
5. Reconcile the catalogue and evidence register, then run `npm run roadmap:release` on the exact commit you intend to tag. You can use **Actions → Package Cleanser release → Run workflow** on the intended branch before tagging, or run the command locally. The manual workflow does not publish a release. Stable-release VSIX uploads recheck the roadmap at the release tag; prerelease packaging is unchanged. Publish a stable release only after the release criteria and feature gates pass.

## Workstreams

Workstreams follow dependency order where practical. Each item inherits its workstream gate and the scope recorded beside it. A passing test suite alone does not close a feature.

### A. Analysis and optimization

**Completion gate.** Document rule semantics and supported syntax; add positive, negative and edge fixtures for each rule. Resolve symbol identity, side effects, evaluation order and type narrowing before offering fixes. Add bounded reachability and duplicate analysis with explicit limits. Verify idempotence and comment preservation for every edit.

- #30 **Dead code detection**. The analyzer reports unused local bindings and compiler-proven unreachable statements. Whole-file reachability and cross-module dead-code removal are not implemented.
- #36 **Redundant conditions detection**. The analyzer detects constant conditions and repeated stable conditions in else-if chains; broader logical-equivalence analysis is not implemented.
- #45 **Nullish coalescing conversion**. The analyzer suggests ?? for loose null checks whose retained branch reads the same local variable. This avoids truthiness changes; strict equality patterns and non-local expressions are not covered, and no source is rewritten.
- #48 **Nested condition simplification**. The analyzer reports repeated stable conditions in an else-if chain as a review suggestion. General nested-condition rewriting is not performed.
- #50 **Duplicate condition elimination**. The analyzer reports repeated stable conditions in else-if chains. VS Code can remove a directly repeated, comment-free else-if branch while retaining its final else branch; broader branch rewriting is not covered.
- #51 **Unnecessary type assertion detection**. The analyzer reports TypeScript as/type assertions and non-null assertions when the compiler reports the same display type before and after. Broader type-flow analysis and automatic removal are not implemented.
- #53 **Simplification of mathematical expressions**. The analyzer identifies constant literal expressions but does not rewrite algebraic identities or perform numeric simplification.
- #54 **Constant expression evaluation**. The analyzer reports literal-only arithmetic, comparisons, short-circuit logical and conditional expressions with their compile-time result without rewriting code. It does not fold variables, enums, macros, or project-specific constants.
- #56 **Redundant array operation detection**. Reports an identity-map candidate when its callback returns the same parameter; keeps findings informational because map still creates a new array.
- #64 **Unused import removal**. The analyzer detects unused imports with compiler symbols; automatic removal is not implemented.
- #65 **Import path normalization**. Flags relative paths with interior dot or empty segments for review; resolver and symlink behavior prevent automatic normalization.

### B. Symbols and control flow

**Completion gate.** Resolve static calls across included modules, including aliases and destructured bindings. Test shadowing, var hoisting, closures, loop scopes and reference locations. Verify graph edges for branches, labeled transfers, exceptions and finally. Document unresolved dynamic calls and lifetime approximations.

The bounded metrics and Mermaid control-flow scope is implemented. See [Function control flow](docs/analysis-and-recovery.md#function-control-flow) for modeled transfers and approximations.

### C. Project cleanup and documentation analysis

**Completion gate.** Test package scripts, configuration-driven entry points and generated assets with explicit uncertainty. Provide preview, approval and rollback for cleanup candidates. Validate supported JSDoc forms and local Markdown links, headings and coverage against fixtures. Keep remote link checks explicit and network access opt-in.

### D. Recovery, policy and testing

**Completion gate.** Exercise interrupted multi-file writes, stale snapshots, corrupted history and recovery after process termination. Validate approval policy on every write entry point. Test TypeScript project references and compiler comparison limits. Provide a reproducible regression baseline runner. Define and test any aggressive mode before enabling it.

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
- #217 **SQL**. Offline SQL formatting is bundled and write safety uses a default MySQL AST plus exact token preservation; unsupported dialects are safely refused. Database-schema analysis is not provided.
- #218 **Shell scripts**. Offline Bash, Zsh, KornShell, and Bats formatting is bundled; shell execution and semantic analysis are not performed.
- #219 **PowerShell**. Offline PowerShell formatting is bundled with alias rewriting and key sorting disabled; semantic analysis is not provided.
- #221 **Svelte**. Offline Svelte formatting is bundled; framework-specific semantic analysis is not provided.
- #222 **Astro**. Offline Astro formatting is bundled; framework-specific semantic analysis is not provided.

### F. Framework and build intelligence

The bounded project inspection scope for #223–238 is implemented. The audit combines manifests with framework-specific source and configuration checks, records confidence and evidence, separates nested manifests, and never executes project code. See [Framework and build inspection](docs/analysis-and-recovery.md#framework-and-build-inspection) for supported checks and limitations.

### G. Configuration and CLI

**Completion gate.** Test versioned configuration migration and rollback, actionable diagnostics, supported EditorConfig behavior and shared configuration resolution. Add explicit config editing with validation. Verify interactive terminal behavior with non-TTY input and cancellation. Document distribution and terminal UI boundaries.

### H. Editor and CI integrations

**Completion gate.** Test versioned code actions, explanations, file cleanup and approval enforcement in supported editor clients. Verify CI starter and reporting behavior with permission failures and redaction. Test live publishing only in an authorized test repository. Record client setup and supported integration boundaries.

- #290 **JetBrains integration**. Generates JetBrains LSP Connection Manager launch fields using actual Node/CLI paths and supported file patterns. Protocol and output are exercised by local fixtures; native plugin/installer and live JetBrains client verification remain open.
- #291 **Neovim integration**. Generates executable Neovim 0.11+ Lua LSP configuration and can exclusively install the snippet into an explicitly chosen directory. Lua parsing and shared server behavior are tested; live Neovim client verification/native plugin distribution remain open.
- #292 **Sublime Text integration**. Generates Sublime LSP JSON settings and supports exclusive installation into the chosen User settings directory without overwriting other settings. Settings and protocol fixtures pass; live Sublime verification/native package distribution remain open.

### I. Performance and workspaces

The bounded scanning, caching, workspace and resource-control scope is implemented. See [performance budgets](docs/analysis-and-recovery.md#performance-budgets) and the reproducible scale benchmark. Cross-platform release verification remains required.

### J. Extensibility and delivery

**Completion gate.** Define and test plugin registration, version compatibility, dependency resolution and isolation boundaries. Verify adapter writes and semantic checks. Specify trusted pack distribution and updates. Complete command documentation, examples, API reference and playground deployment requirements with reproducible release checks.

- #332 **Rule marketplace**. Bundled pack catalogue supports list/show/install/export, third-party local publish/inspect/import as checksummed declarative versioned bundles, explicit config activation and exclusive installation. Hosted discovery, remote distribution and automated updates remain open.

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
