# Cleanser examples

Install the repository dependencies with `npm ci` first. All examples run locally without credentials or publishing.

| Directory          | What to try                                                               |
| ------------------ | ------------------------------------------------------------------------- |
| `javascript`       | JavaScript formatting and analysis                                        |
| `typescript`       | TypeScript formatting and analysis                                        |
| `toml`             | TOML tables, arrays and offline validation                                |
| `xml`              | Namespaced XML and offline validation                                     |
| `formatters`       | Samples for bundled formatter families, including SVG, web, shell and SQL |
| `plugin-api`       | Custom analysis rules using the local plugin API                          |
| `language-adapter` | A custom formatter with verification                                      |
| `local-ci`         | Read-only local CI checks for the four project examples                   |

From the repository root, run a project check and preview with

```sh
cd examples/toml
node ../../src/cli.js check
node ../../src/cli.js preview
node ../../src/cli.js analyze --format=json
```

Use the same commands from `javascript`, `typescript`, `xml` or `formatters`. Analysis may report informational or warning findings in the code samples. Each project has its own `.cleanser.clns`.

From the repository root, run the extension examples and the local CI simulation with

```sh
node examples/plugin-api/run.mjs
node examples/language-adapter/run.mjs
node examples/local-ci/run.mjs
```

The CI script fails on formatting differences or analysis errors. It does not change files, contact a provider or publish reports.

## Receipt workspace and recovery

The `workspace` project contains a Vue receipt component and a TypeScript order package. Its root configuration approves formatting the order file on save and declines the component. The order package also has a stricter unused-variable rule. These are source fixtures for Cleanser. Running the frontend or installing Vue is unnecessary.

Run the following from the repository root.

```sh
node examples/workflows/run.mjs
cd examples/workspace
node ../../src/cli.js status
node ../../src/cli.js check
node ../../src/cli.js preview
```

The workflow script copies six known inputs into a temporary directory. It verifies the object shorthand preview under both approval decisions, simulates a save of both sources and restores the original order file from its backup. It checks the declined component byte for byte before deleting the temporary directory. Expect three success messages. The checked-in project should list both decisions, with zero formatting changes.

## CI providers

The same script validates the read-only [GitHub Actions example](workflows/github.yml). The example targets this repository's local action and selects the receipt workspace. It stays outside the active workflow directory. The script also generates and parses GitLab CI and Bitbucket Pipelines starters in the temporary directory. Their commands assume a checkout with the repository's package scripts and lockfile. No remote jobs are started. See the [provider guide](../docs/ci-integrations.md) for prerequisites.

## Additional languages

The `formatters/total.*` files show calculation functions in Python, C, C++, C#, Dart, Go, Kotlin, Lua, Ruby, Rust and Swift. The formatter checks these files without running their code. See the [support matrix](../docs/formatter-support.md) for the limits of whitespace cleanup. To validate all projects, run `node --test tests/examples.test.js` from the repository root.
