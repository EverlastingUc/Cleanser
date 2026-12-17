# GitHub Actions

Cleanser provides a consumer-facing composite action for a read-only formatting check.

## Basic workflow

Add a workflow such as `.github/workflows/cleanser.yml` to the project using Cleanser:

```yaml
name: Cleanser

on: [push, pull_request]

permissions:
  contents: read

jobs:
  formatting:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: EverlastingUc/Cleanser@main
        with:
          node-version: "22"
          project-directory: "."
```

The action installs Cleanser's production dependencies in its own action directory, then runs `cleanser check` from the selected project directory. It does not format, rewrite, stage, or commit project files.

## Inputs

| Input               | Default | Description                                                               |
| ------------------- | ------- | ------------------------------------------------------------------------- |
| `node-version`      | `22`    | Node.js version used to run Cleanser.                                     |
| `project-directory` | `.`     | Project directory relative to the GitHub workspace. Useful for monorepos. |

For a monorepo, set `project-directory` to the package or application directory containing the Cleanser configuration and source files.

The action currently runs the read-only `check` command only. It does not upload SARIF, publish pull-request annotations, run cleanup writes, or post reports remotely. The dependencies are installed on each action invocation; dependency caching is not yet included.

For reproducible workflows, replace the moving `@main` reference with a reviewed immutable commit SHA.
