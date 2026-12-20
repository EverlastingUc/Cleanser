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
