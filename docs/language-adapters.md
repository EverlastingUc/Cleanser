# Custom language adapters

Cleanser exposes a JavaScript and TypeScript API at `cleanser/language-adapters` for projects that need to format a file type outside the built-in formatter set.

A custom adapter is an explicitly constructed object. It is not automatically discovered by the CLI, and it does not install dependencies or register itself globally.

## Runnable example

From the repository root, run:

```sh
node ./examples/language-adapter/run.mjs
```

The example formats a small `.kv` team-configuration file. It normalizes spaces around assignments, retains comments, and verifies that the parsed key/value entries remain identical. The sample grammar is intentionally small: lowercase keys, one assignment per line, and unescaped string values.

## Adapter contract

`defineLanguageAdapter` validates and freezes an adapter descriptor with these fields:

- `id`: a stable lowercase identifier using letters, digits, and hyphens.
- `extensions`: a non-empty list of unique lowercase extensions, each beginning with a dot.
- `description`: an optional string.
- `format(source, context)`: returns formatted text, either synchronously or as a Promise.
- `verify(original, formatted, context)`: returns `true` only when the formatted output is semantically equivalent to the original.

The context is frozen and contains the project-relative `filePath`. The formatter must return a string. The verifier must return exactly `true`; `false`, another value, or a thrown error causes the formatting result to be rejected.

## Resolve and run an adapter

`createLanguageAdapterRegistry` builds an immutable registry and rejects duplicate adapter IDs or overlapping file extensions. Its `resolve(filePath)` method selects an adapter by extension (case-insensitive) or returns `undefined` when none matches.

`formatWithLanguageAdapter(adapter, source, filePath)` checks that the file extension is supported, calls the formatter, then calls the semantic verifier. It returns the formatted string only after verification succeeds. It does not write the file; the caller remains responsible for applying the result and following its own backup and write-safety policy.

## Semantic verification is mandatory

The verifier is the adapter's safety boundary. It must compare the meaning of the source, not merely check that formatting looks plausible. For a structured language, parse both versions into an appropriate semantic representation and compare the properties that define equivalence. Reject output whenever parsing fails or equivalence cannot be established.

The included `.kv` example compares parsed ordered key/value entries, rejects malformed lines and duplicate keys, and leaves comments out of the semantic model. That verifier is suitable only for the documented toy grammar; it is not a general-purpose configuration parser.

## Limitations and trust

Adapters are ordinary JavaScript callbacks running in the host process; they are not sandboxed. Only load adapter code and dependencies that you trust. Keep formatting and verification deterministic and free of side effects.

For an explicitly trusted, default-export adapter, use `cleanser adapter example.kv --trust-adapter=tools/kv.mjs`. Include the target glob in your configuration. This command returns a verified diff and does not write the file. It does not automatically discover adapters or install dependencies. The module executes in the CLI process with the user's permissions.

## Project preview and approved application

```sh
cleanser extension scaffold adapter example
cleanser adapter project --trust-adapter=.cleanser-extensions/example.cleanser-extension.json
cleanser adapter project --trust-adapter=.cleanser-extensions/example.cleanser-extension.json --apply
```

The scaffold supplies an identity formatter and verifier as a safe starting
point; implement language-aware formatting and verification. Project mode
discovers matching included, non-ignored regular files. Built-in extensions
cannot be replaced in project mode. The adapter must confirm semantic
equivalence and produce idempotent output. Application requires an explicit
APPROVE for every target, preserves declined and undecided files, and goes
through the normal transaction, backup, stale-source and history safeguards.
No custom project writes occur on preparation/verification failure.
Dependency pins and versioned manifest validation use the same trusted
extension contract as plugins. No custom adapter is discovered and executed
automatically.
