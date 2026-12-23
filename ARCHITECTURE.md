# Cleanser architecture

Cleanser is a Node.js CLI and editor integration for deterministic formatting
and static analysis. Its core runs locally. Optional integrations and trusted
extensions have separate execution and permission boundaries.

## Main components

| Area          | Source                                                                                | Responsibility                                                  |
| ------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| CLI           | `src/cli.js`, `src/command-reference.js`                                              | Parse commands, dispatch operations and present results.        |
| Configuration | `src/config.js`, `src/editorconfig.js`                                                | Validate settings, resolve inheritance and per-file overrides.  |
| Formatting    | `src/cleaner.js`, `src/polyglot.js`                                                   | Discover supported files, format and verify proposed output.    |
| Analysis      | `src/analyzer.js`, `src/project-audit.js`                                             | Produce read-only findings and project inspection results.      |
| Safety        | `src/approval-policy.js`, `src/transaction-journal.js`, `src/transaction-recovery.js` | Enforce approval boundaries and recover interrupted writes.     |
| Editors       | `src/lsp.js`, `vscode/extension.cjs`, `editors/`                                      | Expose diagnostics and formatting through editor clients.       |
| Extensions    | `src/plugin-api.js`, `src/language-adapters.js`                                       | Define trusted extension interfaces and verification contracts. |

## Data flow

1. Load and validate project configuration.
2. Discover eligible files within the project boundary.
3. Parse source and compute diagnostics or proposed formatting.
4. Verify proposed output using the supported language checks.
5. For authorized writes, create backups and record transaction state before
   replacing files. Recovery commands inspect or resolve interrupted work.

Analysis and preview commands are read-only. Manual cleanup, automatic
formatting and safe refactoring have distinct authorization paths. A successful
syntax or equivalence check does not prove runtime correctness.

## Further reading

- [Detailed analysis and recovery](docs/analysis-and-recovery.md)
- [Formatter support and limits](docs/formatter-support.md)
- [Plugin API](docs/plugin-api.md)
- [Language adapters](docs/language-adapters.md)
- [Architecture decisions](docs/decisions/README.md)
