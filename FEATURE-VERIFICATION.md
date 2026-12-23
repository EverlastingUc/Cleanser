# Cleanser feature verification

## Current catalogue

| Status      | Count |
| ----------- | ----: |
| Implemented |   337 |
| Partial     |     0 |
| Planned     |     0 |
| Duplicate   |     4 |

The catalogue contains 337 canonical features, with none currently marked partial. Current scope and feature-level source and test evidence are recorded in [the catalogue](feature-catalogue.json) and [verification register](FEATURE-VERIFICATION.json). A catalogue label does not independently establish a runtime pass for every possible input. The [release roadmap](ROADMAP.md) lists the remaining gates.

AST Explorer moved from the additional entry CAT-341 to CAT-342. Its legacy ID applies only in the additional feature list. The numbered entry #341 remains regular expression risk detection. The CLI command `ast` is unchanged. Neither additional features nor duplicate entries contribute to the canonical count.

The following historical reconciliation and CI results describe earlier revisions. They are retained for traceability.

## Historical Step 2 reconciliation

**Step 2 outcome: COMPLETE (static feature-to-source/test reconciliation).**

This pass reconciles every canonical catalogue entry with the implementation area and the existing test suites. It does not promote catalogue labels into individual runtime-pass claims.

- Repository: `EverlastingUc/Cleanser`
- Branch: `main`
- Audited revision: `b125c890643450dd396ff276d196bd8d7e8eaaec`
- Catalogue: `feature-catalogue.json`
- Feature-level evidence register: [`FEATURE-VERIFICATION.json`](./FEATURE-VERIFICATION.json)

## 1. Historical Step 2 inventory

The catalogue contains 341 numbered entries, of which 337 are canonical features and 4 are explicitly marked duplicates.

| Catalogue status | Count | Interpretation in this audit                                                                                                      |
| ---------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------- |
| Implemented      | 208   | Implementation surface exists in its mapped source area; category-level tests are linked. This is not a per-feature runtime pass. |
| Partial          | 114   | A scoped implementation exists; the catalogue's limitations remain part of the feature definition.                                |
| Planned          | 15    | Not implemented, according to the catalogue.                                                                                      |
| Duplicate        | 4     | Repeated capability; excluded from the 337 canonical features.                                                                    |

No catalogue status was silently changed. In particular, a broad feature name is not treated as fully delivered when its own notes describe only metadata detection, suggestions, or a narrower subset.

## 2. What was checked

All 337 canonical entries have an individual record in `FEATURE-VERIFICATION.json`. Each record preserves the feature ID, name, category, catalogue status, scope notes, and links to the relevant source modules and test files. All four duplicate records are retained separately, with their duplicate target where specified.

The source/test evidence map covers these areas:

| Category                               | Main implementation area                                                | Relevant test suites                                                            |
| -------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Code Formatting Engine                 | Cleaner, EditorConfig, semantic verification                            | cleaner, editorconfig                                                           |
| Code Quality Detection                 | Analyzer, dependency graph, control flow                                | analyzer, dependency graph                                                      |
| Code Optimization                      | Analyzer and safe fixes                                                 | analyzer, cleaner                                                               |
| Import and Dependency Management       | Analyzer, dependency graph, project audit                               | analyzer, dependency graph, project audit                                       |
| Security and Risk Detection            | Analyzer, risk classification, safe writes                              | analyzer, risk, cleaner                                                         |
| Code Complexity Analysis               | Analyzer metrics and project metrics                                    | analyzer, metrics                                                               |
| Code Structure Analysis                | Analyzer, control-flow/dependency graphs, metrics                       | analyzer, dependency graph, metrics                                             |
| Project Cleanup                        | Project audit, cleaner, dependency graph                                | project audit, cleaner, dependency graph                                        |
| Documentation and Comment Analysis     | Documentation audit and project audit                                   | documentation audit, project audit                                              |
| Git Intelligence                       | Git tools, backup history, hooks                                        | git tools, history, hooks, CLI                                                  |
| Testing and Verification               | Type checking, compiler comparison, formatter verification, watcher     | typecheck, compiler comparison, cleaner, watcher                                |
| Advanced Safety System                 | Cleaner, risk, history, hooks                                           | cleaner, risk, history, hooks, watcher                                          |
| Multi-Language Support                 | Cleaner formatter registry and language adapters                        | cleaner, language adapters                                                      |
| Framework and Ecosystem Support        | Framework detection and project audit                                   | project audit                                                                   |
| Configuration System                   | Config loader, config migration, EditorConfig                           | config, config migration, editorconfig                                          |
| CLI Experience                         | CLI command implementation                                              | CLI                                                                             |
| IDE Integrations                       | LSP, VS Code extension, analyzer and cleaner                            | LSP, analyzer, cleaner                                                          |
| GitHub and CI/CD                       | CI templates, pull-request report, Git tools                            | CI, git tools, CLI                                                              |
| Performance and Scalability            | File cache, cleaner, analyzer, watcher                                  | file-cache, cleaner, analyzer, watcher                                          |
| Reporting, Extensibility and Community | Metrics, plugin/language APIs, playground, score, snapshots, PR reports | metrics, plugin API, language adapters, playground, score, snapshots, git tools |

The register validates that every evidence path exists in the audited repository tree. Most evidence is category-level; isolated regression assertions are identified where available. Aggregate category tests are not treated as proof of every individual capability.

## 3. Historical scope conclusions

The following limitations applied at the audited historical revision. Consult the current catalogue for updated scope.

- **Optimization:** several rules are advisory; safe quick fixes cover only selected comment-free transformations.
- **Imports and dependencies:** unused imports are detected but not automatically removed; duplicate imports are reported but not merged; unused-package results are candidates, not proof.
- **Framework support:** framework/build metadata is detected, but the catalogue does not claim deep framework-specific semantic analysis.
- **Languages:** Python, C, C++, Rust, C#, Go, Ruby, Swift, Kotlin, Dart, and Lua remain Planned. Several other formats have formatter support without general-purpose semantic analysis.
- **Code structure:** call relationships, class relationships, control-flow and variable-lifetime data are bounded/syntactic rather than complete cross-module or interprocedural models.
- **Safety/history:** undo restores the original backup; redo, multi-step history, durable hash manifests and automatic crash-transaction replay are not present.
- **Extensibility:** public plugin/language-adapter APIs exist; automatic discovery, installation, marketplace distribution and full CLI registration are not delivered.
- **CI/CD:** repository workflows and starter templates exist; consumer-facing GitHub Actions and automatic PR annotation publishing are not complete.

These limitations are reflected by the existing Partial/Planned catalogue states and their notes. The catalogue was not edited because this pass did not establish evidence to justify changing those declarations.

## 4. Runtime evidence from GitHub Actions

The latest test workflow for the audited revision is [run 45474716491](https://github.com/EverlastingUc/Cleanser/actions/runs/45474716491).

Each matrix job ran the Node test suite and reported 213 tests:

| Platform | Node | Passed | Failed |
| -------- | ---- | ------ | ------ |
| Ubuntu   | 20   | 212    | 1      |
| Ubuntu   | 22   | 212    | 1      |
| macOS    | 20   | 212    | 1      |
| macOS    | 22   | 212    | 1      |
| Windows  | 20   | 209    | 3      |
| Windows  | 22   | 209    | 3      |

All six jobs failed at `npm test`. The subsequent `npm run check` step was skipped, and the dependent VS Code packaging job was skipped. Therefore CI is **not green**, and the project is not release-ready based on this run.

### Failure triage for the next step

1. **Cleanup score:** `tests/score.test.js` expects 100, but CI reports 99.5. `src/score.js` deliberately subtracts 0.5 per informational finding; the test fixture or score expectation is inconsistent with the findings generated for it. This needs a focused decision and regression test.
2. **Windows rules/config test:** `tests/cli.test.js` replaces an LF-only multi-line string. The Windows failure indicates the replacement did not change the template. This test is line-ending-sensitive and should be made platform-independent.
3. **Windows examples formatting test:** `tests/examples.test.js` reports that at least one example file is not unchanged under the formatter on Windows. The CI log does not identify the exact file/result, so the cause must be reproduced and inspected before choosing a fix.

These are recorded, not fixed in Step 2; bug fixing and full test re-validation belong in Step 3.

## 5. Verification boundary

- The GitHub Actions logs are the runtime evidence used here; they show the complete test suite executing on all six OS/Node combinations.
- The remote assistant environment could not resolve `github.com` for a local clone, so `npm test` was not independently executed in a local shell during this pass.
- Aggregate test totals do not prove that every individual feature passed. The feature register makes this boundary explicit rather than inventing per-feature test results.
- The separate TypeScript API type-check, syntax-check command, and VS Code packaging step were not confirmed by this failed workflow because the workflow stopped after `npm test`.

## 6. Step 2 deliverables

- [x] Reconciled 341 numbered entries: 337 canonical + 4 duplicates.
- [x] Counted and reconciled all catalogue status labels.
- [x] Created an individual evidence record for each of the 336 canonical features.
- [x] Linked each feature to its category's source modules and test suites.
- [x] Retained exact documented limitations for Partial and Planned features.
- [x] Recorded the six CI matrix outcomes and all three distinct failure signatures.
- [x] Preserved catalogue status labels where evidence did not justify reclassification.

**Step 2 is complete as a static source/test reconciliation.** Individual runtime proof is explicitly not claimed; the observed CI failures are carried forward to Step 3.

## 7. Approval-policy follow-up

The later [CI run 50530085596](https://github.com/EverlastingUc/Cleanser/actions/runs/50530085596)
passed the Node test suites on all six Ubuntu, macOS and Windows combinations
(Node 20 and 22). The repository formatting check failed on all six because
four tracked files needed formatting. The follow-up separates those
formatting-only corrections from the approval-policy changes.

Targeted regression coverage now includes portable path decisions, POSIX
backslash alias prevention, rejected immediate formatting, configuration
conflicts and inherited decisions, watcher lock recovery, VS Code save and
range behavior, and full/range LSP requests. Extension behavior is exercised
through a mocked VS Code API, not through an interactive editor session.
These checks do not reclassify the remaining Partial or Planned features.
