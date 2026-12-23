# Architecture guide

This guide describes the main boundaries of Cleanser. See the [repository overview](../ARCHITECTURE.md) for the project layout.

## Execution flow

1. The CLI or editor receives a file or workspace request.
2. Configuration loading resolves project settings, file selection, and approvals.
3. Formatting and analysis use the relevant language support and rules.
4. The caller reports findings or applies eligible changes through the guarded write path.

Checks and previews are read-only. Operations that write files should retain the existing backup and recovery protections.

## Main components

| Location               | Responsibility                           |
| ---------------------- | ---------------------------------------- |
| `src/cli.js`           | Command parsing and terminal entry point |
| `src/config.js`        | Configuration loading and validation     |
| `src/cleaner.js`       | Formatting and workspace operations      |
| `src/analyzer.js`      | Static analysis and supported fixes      |
| `src/lsp.js`           | Language Server Protocol integration     |
| `vscode/extension.cjs` | VS Code commands and editor integration  |
| `tests/`               | Regression and integration tests         |

## Extension boundaries

Language adapters and plugins execute code in the host process. Only load trusted modules. Review the [plugin API](plugin-api.md) and [language adapter guide](language-adapters.md) before integrating one.

## Change discipline

Keep shared behavior in the core so terminal and editor clients agree. Add tests for both successful and rejected operations when changing write safety, configuration, or diagnostics.
