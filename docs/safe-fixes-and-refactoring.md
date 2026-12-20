# Safe Fixes and Refactoring

Cleanser treats analyzer fixes as source edits that require explicit safety checks. A diagnostic is not automatically fixable merely because it has a suggested replacement.

## Safe-fix plans

The analyzer exposes two plan functions:

- `createSafeFixPlan(source, filePath, findings)` derives the currently supported edits from a single source snapshot.
- `applySafeFixPlan(source, plan)` returns the updated source text without performing filesystem writes.

A plan includes a SHA-256 hash and the UTF-16 source length of the exact text used to derive its offsets, plus an integrity digest over the planned edits and conflicts. Applying the plan to any other source snapshot fails with a stale-plan error; changing the plan's edits also invalidates its integrity digest. This intentionally rejects even unrelated edits elsewhere in the file: recomputing diagnostics is safer than attempting to rebase character offsets.

## Conflicting edits

Duplicate edits are deduplicated. If two distinct candidate edits overlap or begin at the same offset, both candidates are excluded and recorded in `plan.conflicts`. Cleanser does not silently pick one edit based on ordering. Non-overlapping edits are applied from the end of the file toward the beginning so earlier offsets remain valid.

The application function validates the plan again. Invalid ranges, non-string replacements, and overlapping edits cause the entire application to fail before returning changed text.

Every finding receives an assessment with a fixability flag, a confidence level, and an explanation. `HIGH` means the exact syntax matched a conservative, rule-specific transformation; it is not a proof of whole-program correctness. `LOW` means the finding remains for manual review or its candidate was excluded because of a conflict.

## VS Code workflow

Diagnostics are associated with the document version and source hash that were actually analyzed. Quick-fix actions are withheld when the open document no longer matches that analysis snapshot. A single diagnostic quick-fix action also records the document version and source hash; when invoked, Cleanser revalidates both and recalculates the fix before applying it.

The batch command, **Cleanser: Apply Safe Fixes to Current File**, uses a review-first workflow:

1. The file must be saved and included in the configured project scope.
2. Cleanser analyzes the current file and creates a safe-fix plan.
3. Conflicting fixes are excluded and reported.
4. Cleanser opens a before/after diff.
5. The user explicitly approves applying the fixes.
6. Cleanser rechecks the open document version, dirty state, and on-disk contents before applying one consolidated edit.

The resulting editor changes remain unsaved so the developer can inspect them before saving.

## Safety boundaries

- Fixes are limited to analyzer rules that implement a specific, guarded quick-fix transformation.
- Comments are preserved by declining transformations whose target ranges contain comments where required by the rule.
- A source snapshot mismatch invalidates the whole plan; Cleanser does not attempt offset rebasing.
- The functions in `src/analyzer.js` only produce text. They do not write files, create backups, or commit changes.
- The existing formatter still uses AST-equivalence verification before filesystem writes. That check is a structural safeguard, not a formal proof of behavioral equivalence.
- No automatic fix is guaranteed to preserve all runtime behavior in every dynamic JavaScript or TypeScript environment. Review the preview and tests before accepting changes.

## Project-wide refactoring API

`previewProjectSafeFixes({ root, config, changedFiles })` performs read-only analysis across supported JavaScript and TypeScript project files. It captures source contents first, supplies those exact snapshots to the analyzer, and builds a per-file safe-fix plan plus unified diff. The returned project plan is tied to a digest of every source hash, output hash, and per-file plan digest.

`applyProjectSafeFixes({ root, config, plan, confirmed: true })` applies the previewed plans as one transaction. It rejects stale or modified plans, requires explicit confirmation, checks all target files before creating backups, creates backups before the first write, and uses atomic replacements. If a later write fails, previously written files are restored in reverse order only when their contents still match Cleanser's output. Any file changed externally is not overwritten during rollback; the original backup remains available.

The project API accepts an internal `operations` override for deterministic failure-injection tests. Normal callers should omit it.

## Current limitations

Project-wide plans support guarded application and best-effort rollback as described above. Arbitrary refactorings and formal proofs of semantic preservation are outside the supported scope.

## Safe and aggressive modes

The default `cleanser.mode: safe` retains conservative quick fixes. Set
`cleanser.mode: aggressive` to additionally allow removing an unused,
explicitly type-only single named import when another module marker remains.
The rule approval policy still applies. Value imports and imports with comments
are left unchanged. Review the preview before applying edits. Formatting and
source-preservation checks remain enabled in both modes.
