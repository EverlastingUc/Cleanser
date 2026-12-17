# GitHub Actions

Cleanser provides a consumer-facing composite action for read-only formatting checks and optional GitHub code-scanning annotations.

## Basic formatting workflow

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

## SARIF and pull-request code-scanning annotations

SARIF upload is opt-in. To publish analyzer findings in GitHub code scanning, grant the workflow `security-events: write` permission and enable `upload-sarif`:

```yaml
name: Cleanser analysis

on: [push, pull_request]

permissions:
  contents: read
  security-events: write

jobs:
  analysis:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: EverlastingUc/Cleanser@main
        with:
          node-version: "22"
          project-directory: "packages/web"
          upload-sarif: "true"
          sarif-category: "cleanser"
          fail-on-findings: "false"
```

The action runs `cleanser report --format=sarif`, validates the SARIF 2.1.0 document, and uploads it through GitHub's `github/codeql-action/upload-sarif@v4`. Source URIs are normalized to repository-root-relative paths, including when `project-directory` selects a monorepo package. Results use the configured category. Uploading requires a repository where GitHub code scanning is available and a token with `security-events: write`; fork pull-request workflows do not normally receive that write permission.

Set `fail-on-findings: "true"` to fail the job after the report has been generated and, when enabled, uploaded. The `has-findings` action output reports whether any SARIF results were produced.

## Inputs

| Input               | Default    | Description                                                               |
| ------------------- | ---------- | ------------------------------------------------------------------------- |
| `node-version`      | `22`       | Node.js version used to run Cleanser.                                     |
| `project-directory` | `.`        | Project directory relative to the GitHub workspace. Useful for monorepos. |
| `upload-sarif`      | `false`    | Upload SARIF results to GitHub code scanning.                             |
| `fail-on-findings`  | `false`    | Fail after reporting when analyzer findings exist.                        |
| `sarif-category`    | `cleanser` | Category assigned to this analysis.                                       |

## Outputs

| Output         | Description                                           |
| -------------- | ----------------------------------------------------- |
| `has-findings` | `true` when the generated SARIF contains any results. |

For a monorepo, set `project-directory` to the package or application directory containing the Cleanser configuration and source files.

The action does not run cleanup writes, post pull-request comments, or cache the installed dependencies. For reproducible workflows, replace the moving `@main` reference with a reviewed immutable commit SHA.
