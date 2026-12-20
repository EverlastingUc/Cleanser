# Step 5 — Code Optimization

## Supported optimization suggestions

The analyzer provides conservative suggestions for the Code Optimization catalogue (IDs 41–60), including binding declarations, template literals, nullish operators, boolean ternaries, repeated conditions, type assertions, parentheses, constant expressions, identity maps, object shorthand, empty spreads, redundant returns, and unnecessary `return await`.

## Explicit fixes

Quick fixes are opt-in editor actions or explicitly approved CLI refactorings. Analysis itself never modifies source files.

- **Nullish coalescing:** converts only a loose null check whose retained branch is the same identifier, preserving the fallback branch and its evaluation timing.
- **Optional chaining:** supports stable local nullish guards with direct property or element access and an unshadowed `undefined` or `void 0` fallback. Paired strict comparisons can be converted when equivalent.
- Both transformations reject source ranges containing comments.
- Single strict-null comparisons are not rewritten because they do not cover undefined.
- Existing fixes for template literals, boolean ternaries, object shorthand, redundant parentheses, repeated branches, and empty spreads remain deliberately narrow.

## Deliberate limitations

- No broad algebraic simplification or speculative control-flow restructuring is performed.
- Identity `map` is reported as informational because `map` still allocates a new array.
- Constant folding is limited to literal-only expressions; variables and project-specific constants are not evaluated.
- Suggestions that lack a provably safe source transformation remain review-only.

## Verification

Feature-level fixtures are linked from `FEATURE-VERIFICATION.json`. The analyzer and CLI test suites exercise supported suggestions and guarded fixes. Consult the repository Actions history for results on a specific revision.

## Duplicate function review

Set `cleanser.analysis.duplicate_min_statements` to an integer from 4 to 64. The default of 4 excludes empty statements. Structural comparison normalizes local bindings, retains external identities, literal values and property names, and suppresses nested findings covered by a matching outer function. Generated directories, generated or minified suffixes, generated headers, malformed files and bodies over one million UTF-16 code units are skipped. The scan stops above 20,000 eligible bodies or 32 million combined code units.

Near matches require explicitly enabling `near-duplicate-code`. Up to 2,000 functions of 5 to 64 statements are indexed, with at most 32 postings per statement and 64 candidates per comparison. Four shared statements and at least 80 percent overlap are required. Similarity can miss cases and does not establish equivalent effects. Both rules are review-only.
