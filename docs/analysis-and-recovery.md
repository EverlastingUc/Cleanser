# Analysis, policy and recovery

## Explore code

Run these commands from a configured project directory.

```sh
cleanser symbols
cleanser analyze --format=ndjson
cleanser metrics --format=json
cleanser trends
cleanser trends --record
```

The symbols JSON connects JavaScript and TypeScript declarations, lexical scopes, references, calls, and class ancestry by numeric ID. IDs apply only to one report. Resolution uses included project sources in memory. The engine does not load external package code or project compiler plugins. A null call target is unresolved. A null caller is top-level or anonymous. Last reference lines measure static text positions, not runtime lifetime. See the [language matrix](formatter-support.md) for additional grammars.

NDJSON emits sorted findings one per line and honors stdout backpressure. The analysis phase still collects findings before output. Metrics use up to two worker threads for 32 or more candidates on multi-core systems. Workers have a 256 MiB old-generation limit and a 60-second per-task timeout. These limits do not cap the entire process. The read-only syntax cache stores at most 64 trees, with at most 2 MiB of source in total and 256 KiB per entry. Type-checking programs have separate trees.

The default trends command reads the latest baseline without writing. The record option saves up to 200 time-stamped samples in `.cleanser-history/quality-v1.json`. Deltas are current minus previous. Samples include counts and scores only. Compare runs with matching configuration and project scope.

## Authorize fixes by rule

```yaml
cleanser:
  rule_approvals:
    object-shorthand: APPROVE
    duplicate-import: DECLINE
```

When this mapping exists, only explicitly approved rules may contribute edits. An empty mapping denies all fixes unless inherited entries remain. Child decisions override parent entries. Unknown IDs and malformed decisions fail validation. This leaves diagnostic severities, the separate file approval policy, and manual confirmation requirements intact. Omitting this setting throughout the inheritance chain retains legacy behavior. Use `cleanser rules` for IDs.

## Review and replay cleanup runs

```sh
cleanser history --runs
cleanser history --verify
cleanser undo --run=RUN_ID --yes
cleanser redo --run=RUN_ID --yes
```

Replace RUN_ID with the UUID printed by history. Verification reads both snapshots and checks sizes and hashes against the local manifest. Protect the history directory like the original source. Its checksums cannot authenticate an untrusted replacement manifest.

Undo requires all current files to match the recorded formatted versions. Redo requires the original versions. Both check the current configuration, paths and bytes, then use the project lock and atomic per-file writes. If a write fails, Cleanser attempts reverse-order rollback and reports any file requiring manual review. External edits and process crashes can interrupt recovery. There is no background journal replay. For several overlapping runs, undo newest first and redo oldest first.

## Local rule packs

```sh
cleanser packs list
cleanser packs show imports
cleanser packs install imports@1.0.0
```

Installation creates a versioned configuration file exclusively and never enables it automatically. Review it, then set `cleanser.extends` to the returned filename if appropriate. If you already extend a team config, merge the desired rules into that config instead. The bundled catalogue operates offline. It has no third-party upload or remote update service.

## Find similar function bodies

Near-duplicate detection is disabled by default. Enable it in `.cleanser.clns` when reviewing a project for repeated code.

```yaml
cleanser:
  analysis:
    rules:
      near-duplicate-code: info
```

Run `cleanser analyze` to see candidates. The rule compares normalized statements in JavaScript and TypeScript function bodies. It reports at least 80% shared statements, with at least four shared statements and five statements per body. Exact duplicates remain under `duplicate-code`. Statement order is not considered by the similarity score, so review the actual code before deciding to refactor. No automatic fix is offered.

To bound work, the search indexes at most 2,000 eligible functions, considers bodies of 5–64 statements and checks at most 64 indexed candidates per function. The index also caps each statement's candidate list at 32. These limits can omit matches. Similarity does not establish semantic equivalence.

## Documentation coverage

The project audit reports Markdown document and heading counts, local link
counts, and the number of documents linked from another scanned document.
Unlinked documents include entry points such as the README. These counts
describe the scanned link structure and do not measure content quality.

Local link validation supports inline links and images, full, collapsed and
shortcut references, and unused reference definitions. Each resolved reference
use counts once; an unused definition counts once. Duplicate definitions use
the first definition, and undefined reference syntax is treated as Markdown
text. Code examples are excluded. URL paths and fragments are decoded separately;
malformed encodings, missing local targets, symlinks and targets outside the
project are reported. Heading fragments are checked against scanned Markdown
documents. Remote URLs are skipped without network requests.
