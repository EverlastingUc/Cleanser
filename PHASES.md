# Cleanser Development Phases

For the current release plan and remaining feature gates, see [ROADMAP.md](ROADMAP.md). This document preserves historical phase notes.

Cleanser is organized into ten development phases, ordered from the easiest work to the most technically demanding. Each phase groups related deliverables and has a completion gate.

The phases are a roadmap, not a claim that every listed capability is missing. Cleanser already contains substantial implementations across these areas; existing work must be verified, completed where partial, and extended only where a clear gap remains. The feature catalogue and verification register remain the source of truth for individual feature status.

## Current implementation notes

The [analysis and recovery guide](docs/analysis-and-recovery.md) and [language matrix](docs/formatter-support.md) describe the latest changes. Earlier phase updates below are historical. The latest register links targeted tests for new scope. Broad platform integration, framework semantics, language formatting and release validation remain incomplete.

## Phase 01 — Beginner: Foundation & Project Health

**Goal:** Establish a reliable, measurable baseline before expanding the product.

- Reconcile the feature catalogue with the current source tree and tests.
- Re-run the complete test, type-check, syntax-check, coverage, and packaging workflows on supported Node.js versions and operating systems.
- Reproduce and fix any failing or platform-specific tests.
- Remove stale, duplicated, or contradictory development documentation.
- Define consistent conventions for diagnostics, severity, file locations, exit codes, and error messages.
- Add regression tests for every bug fixed in this phase.

**Completion gate:** The documented baseline matches the current main branch; required CI jobs pass; known failures and unsupported behavior are explicitly recorded.

## Phase 02 — Basic: Formatting & CLI Reliability

**Goal:** Make everyday Cleanser workflows predictable and safe.

- Verify formatter behavior for every currently supported file type and configuration combination.
- Improve CLI argument validation, help output, command examples, and actionable error messages.
- Test check, clean, init, config, and report workflows against real-world project layouts.
- Strengthen ignore rules, file discovery, path handling, and exclusion behavior.
- Verify deterministic output: identical inputs and configuration must produce identical results.
- Test interrupted writes, backup creation, permission errors, and read-only operation.
- Document the exact formatter support matrix and configuration precedence.

**Completion gate:** Core commands behave consistently across supported platforms and never write outside the selected project scope.

**Implementation update:** CLI formatting limits now reject duplicate `--max-files` or `--max-bytes` options and unsafe integers before project scanning or writes. Regression tests verify that invalid limits leave source files, locks, and backups untouched. The supported extension matrix and configuration precedence are documented in [formatter-support.md](docs/formatter-support.md). Existing formatter, exclusion, symlink, backup, cancellation, and atomic-write suites provide additional coverage; Cross-platform results are available in the repository’s Actions history.

## Phase 03 — Elementary: Static Analysis Completeness

**Goal:** Improve the accuracy, coverage, and explainability of code findings.

- Close documented gaps in duplicate-code and dead-code analysis.
- Improve symbol identity and scope handling across imports, declarations, and files.
- Expand control-flow and data-flow checks without pretending to perform complete whole-program reasoning.
- Reduce false positives in redundant conditions, expressions, types, and optimization suggestions.
- Add rule-specific positive, negative, edge-case, and regression tests.
- Give each finding a stable rule ID, severity, source range, concise explanation, and remediation guidance.
- Clearly distinguish confirmed diagnostics from heuristic suggestions.

**Completion gate:** Every shipped rule has documented scope, stable output, and tests for both detected and non-detected cases.

**Implementation update:** Duplicate-code fingerprints now identify imported references by module specifier and imported binding rather than local alias spelling. Other declared external references use declaration identity where available. Regression coverage checks cross-file alpha-renamed duplicates, confirms aliases of the same imported binding match, and prevents same-named imports from different modules being treated as equivalent. Broader whole-program dead-code analysis remains outside the current implementation. The opt-in near-duplicate rule is described below.

**Additional Phase 03 update:** An opt-in near-duplicate rule compares normalized
function statements with bounded candidate search. It keeps exact duplicates
separate, respects per-file rule settings, and offers no automatic fix.
The [analysis guide](docs/analysis-and-recovery.md) records the limits and
review requirements. Regression tests cover matching, non-matching, exact
duplicates, deterministic results and file overrides. The full Phase 03 gate
still requires per-rule positive and negative evidence.

## Phase 04 — Intermediate: Safe Fixes & Refactoring

**Goal:** Turn selected analysis findings into controlled, reviewable changes.

- Expand automatic fixes only for transformations proven to preserve behavior.
- Add preview/diff output before applying multi-file changes.
- Detect overlapping edits, stale source ranges, and conflicting fixes.
- Preserve comments, formatting, directives, imports, and public API behavior.
- Add fix confidence levels and explain why a finding is or is not automatically fixable.
- Build a refactoring simulation workflow that can show proposed changes without writing them.
- Verify rollback behavior when a multi-file operation fails partway through.

**Completion gate:** Every automatic fix has safety tests, preview support, and a reliable recovery path; uncertain transformations remain suggestions.

**Implementation update:** Analyzer quick-fix plans now bind edits to a SHA-256 source snapshot, report overlapping edit conflicts explicitly, reject tampered or out-of-range plans, and apply disjoint edits from right to left. VS Code quick-fix actions are offered only for diagnostics from the current analysis snapshot and revalidate the document version and source hash before applying. Fix plans also carry an integrity digest covering their edits. Both individual and batch VS Code quick-fix commands open a diff preview, require explicit approval, and recheck the document and disk contents before editing. Batch plans report HIGH/LOW fixability assessments and manual-review reasons. Regression tests cover conflict rejection, disjoint application, stale snapshots, malformed plans, and HIGH/LOW fixability assessments with reasons. A read-only project-wide refactoring planner now captures the exact analyzed source snapshots, aggregates non-conflicting safe edits across files, and produces unified diffs with per-file assessments. Its apply path requires explicit confirmation, checks every source snapshot before writing, creates original backups, uses atomic replacements, and rolls back already-written files in reverse order after a failure. Automated multi-file preview, stale-plan, confirmation, and injected write-failure rollback tests have been added. General semantic-preservation proofs remain outside the scope of rule-specific guarded transformations.

## Phase 05 — Advanced: Dependency & Project Intelligence

**Goal:** Understand project structure beyond individual source files.

- Extend dependency analysis for workspaces, monorepos, package boundaries, and configured aliases.
- Improve unused-package analysis to account for configuration files, scripts, generated code, and dynamic references.
- Expand framework and build-tool detection with explicit confidence and evidence.
- Improve project-wide dependency and import graph exploration.
- Add actionable project health reports and explain each detected issue.
- Strengthen lockfile and manifest consistency checks for supported package managers.
- Keep scans local and read-only unless the user explicitly requests a change.

**Completion gate:** Project-level reports are reproducible, explain their evidence, and clearly state where dynamic or external behavior limits certainty.

**Implementation update:** Unused-module candidate analysis now recognizes direct local package-script entrypoints launched by `node`, `nodejs`, `tsx`, `ts-node`, `bun`, and `deno run`, including simple chained commands, quoted relative paths, and leading environment assignments. It does not execute shell commands, infer wrapper commands, or recurse through nested npm scripts; findings remain informational candidates.

## Phase 06 — Hard: Security & Risk Intelligence

**Goal:** Make security findings more precise, useful, and safe to investigate.

- Expand deterministic detection for insecure APIs, credential exposure, unsafe patterns, and risky configuration.
- Improve context-aware classification to reduce noisy matches.
- Add severity rationale, confidence, affected location, and remediation references to findings.
- Test adversarial inputs, malformed files, large files, and pathological patterns.
- Verify that reports never reveal detected secret values.
- Improve SARIF output and security-report interoperability.
- Keep security analysis offline by default; do not add AI or upload source code to external services.

**Completion gate:** Security rules have adversarial regression coverage, safe reporting, and documented detection limits.

**Implementation update:** Existing deterministic checks cover credential-like literals, PEM private-key blocks, suspicious URLs and embedded credentials, cleartext HTTP, dynamic code and shell execution, weak cryptography, insecure randomness, SQL and HTML injection sinks, path traversal, unsafe deserialization, permissive file modes, and regular-expression backtracking patterns. Regression tests verify that serialized analyzer findings and the `security` CLI do not disclose API-key values, passwords, private-key material, or URL credentials. The CLI test exercises JSON, Markdown, CSV, HTML, and SARIF exports. These rules remain static indicators for review, not full taint analysis or proof of exploitability; confidence scoring and remediation guidance are not yet comprehensive across every rule.

## Phase 07 — Very Hard: Testing & Verification Intelligence

**Goal:** Help developers understand whether changes are adequately verified.

- Improve changed-file and changed-line analysis for Git-based workflows.
- Connect findings with relevant test files where a deterministic relationship can be established.
- Expand compiler/type-check and formatter verification workflows.
- Improve test discovery and test-result reporting without claiming tests prove correctness.
- Add verification summaries for pull requests and local changes.
- Track coverage and verification evidence over time where storage is explicitly configured.
- Distinguish tested behavior, inferred relationships, and unverified assumptions.

**Completion gate:** Verification reports are evidence-based, reproducible, and never overstate what the test suite proves.

## Phase 08 — Expert: Multi-Language & Semantic Analysis

**Goal:** Expand beyond the current JavaScript/TypeScript-centered semantic engine.

- Design a common language-adapter contract for parsing, diagnostics, symbols, and safe transformations.
- Prioritize planned languages using demand, parser/tooling maturity, and testability.
- Add semantic analysis incrementally for each selected language; formatter support alone does not count as semantic support.
- Build language-specific fixtures and cross-language regression tests.
- Improve framework-aware analysis only where reliable project metadata is available.
- Document capability differences between formatting, syntax validation, and semantic analysis.
- Avoid claiming universal language support when only a subset of rules is available.

**Completion gate:** Each newly supported language has a tested adapter, a published capability matrix, and clearly bounded semantic coverage.

## Phase 09 — Master: IDE, Git & Ecosystem Integrations

**Goal:** Deliver a consistent Cleanser experience across developer tools and team workflows.

- Complete and harden VS Code and language-server workflows.
- Improve editor diagnostics, previews, safe fixes, and workspace-level operations.
- Strengthen Git hooks, branch comparisons, changed-file reports, and backup-history workflows.
- Complete consumer-facing CI templates and pull-request reporting workflows.
- Improve the plugin and custom-rule APIs, validation, versioning, and developer documentation.
- Design shared rule-pack distribution without silently installing dependencies.
- Add integration tests for supported editor, Git, and CI environments.

**Completion gate:** Integrations use the same rule behavior and safety guarantees as the CLI, with documented setup and failure handling.

**Implementation update:** The stdio LSP now publishes versioned diagnostics for unsaved JS/TS buffers, returns versioned safe quick-fix edits, applies incremental document changes, and supports multiple workspace folders. Full-file and range formatting remain AST-equivalence checked. Git hook status now distinguishes absent, Cleanser-managed, and foreign hooks without executing or modifying them. Analysis is debounced by 250 ms but scans the workspace; an analysis already in progress cannot be interrupted, and files not present on disk are not analyzed.

**Additional integration update:** The VS Code extension now analyzes unsaved JS/TS editor buffers on open and after edits, with stale-version protection. A consumer-facing composite GitHub Action runs read-only formatting checks and can optionally generate, validate, and upload SARIF 2.1.0 output to GitHub code scanning when the caller grants `security-events: write`; source locations are normalized to repository-root-relative paths, including monorepo packages. The action supports a configurable Node.js version, project directory, SARIF category, fail-on-findings behavior, and optional upserted pull-request report comments. SARIF upload and PR comments are disabled by default and require caller-granted `security-events: write` and `issues: write` permissions respectively; the action does not cache dependencies or perform cleanup writes. JetBrains, Neovim 0.11+, and Sublime Text also have client-specific stdio setup guides with tested configuration examples; all three reuse the generic LSP server rather than separate vendor plugins. The public `cleanser/plugin-api` also has a developer guide and runnable two-rule TypeScript-AST plugin example covering descriptor validation, deterministic findings, dependency-name checks, and the in-process trust boundary; automatic CLI registration and plugin discovery remain unimplemented. The public `cleanser/language-adapters` API also has a developer guide and runnable `.kv` example that resolves by extension, formats source text, and rejects any result whose semantic verifier does not return `true`; adapters remain explicitly invoked and run as trusted in-process code. GitLab CI and Bitbucket Pipelines starter files also have provider-specific setup documentation and tests that parse the examples against the generated templates; these remain non-overwriting, local starter generators rather than remote account integrations. Successful cleanup writes now save timestamped per-run original and formatted snapshots with SHA-256 validation; the legacy first-original backup and restore command remain supported.

**File approval update:** Optional persisted per-file APPROVE/DECLINE decisions
gate automatic watcher writes. Terminal commands update the policy, the watcher
reloads it, and editor formatting integrations respect the policy. See
[the approval guide](docs/file-approvals.md).

## Phase 10 — Extreme: Advanced Intelligence & Production Readiness

**Goal:** Make Cleanser scalable, maintainable, auditable, and ready for stable releases.

- Optimize large-repository scanning, caching, incremental analysis, and memory usage using benchmarks.
- Build reliable historical quality trends and project-level intelligence from explicit local data.
- Complete high-value composite workflows such as a dependency graph explorer, complexity heatmap, cleanup timeline, and explainable quality trends.
- Harden plugin isolation, resource limits, malformed-input handling, and failure recovery.
- Complete public documentation, API references, migration guidance, and release policies.
- Establish compatibility guarantees, semantic versioning, changelog discipline, and reproducible release checks.
- Perform end-to-end testing on representative small, large, and monorepo projects.
- Audit privacy, security, performance, accessibility, and installation/update behavior before stable release.

**Completion gate:** Release criteria are met with reproducible evidence, documented limitations, supported-platform coverage, and a tested upgrade path.

---

## Roadmap rules

1. Work through the phases in order unless a verified blocker requires a dependency-driven change.
2. Keep all project work on the main branch.
3. Do not mark a feature complete because a module or command merely exists; require implementation evidence and relevant tests.
4. Preserve Cleanser's deterministic, local-first, AI-free, safety-first design.
5. Update the feature catalogue and verification register whenever implementation status changes.
6. A phase is complete only when its completion gate is met and the result is verified.
