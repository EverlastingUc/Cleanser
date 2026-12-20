# Cleanser examples

Run examples from the repository root after installing dependencies with `npm ci`.

| Directory          | Purpose                                 |
| ------------------ | --------------------------------------- |
| `javascript`       | JavaScript formatting and analysis      |
| `typescript`       | TypeScript formatting and analysis      |
| `toml`             | TOML formatting                         |
| `xml`              | XML formatting                          |
| `plugin-api`       | Define and run a custom analysis plugin |
| `language-adapter` | Define and verify a custom formatter    |

From an example directory, run `node ../../src/cli.js check` to check it without writing files. Other example directories can be checked the same way.

Run the API examples with `node examples/plugin-api/run.mjs` and `node examples/language-adapter/run.mjs`.
