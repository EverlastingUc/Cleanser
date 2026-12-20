# GitHub Actions

Cleanser provides a consumer-facing composite action for read-only formatting checks and optional GitHub code-scanning and pull-request reporting.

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

## SARIF and code-scanning annotations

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
          project-directory: "."
          upload-sarif: "true"
          sarif-category: "cleanser"
          fail-on-findings: "false"
```

The action runs `cleanser report --format=sarif`, validates the SARIF 2.1.0 document, and uploads it through GitHub's `github/codeql-action/upload-sarif@v4`. Source URIs are normalized to repository-root-relative paths, including when `project-directory` selects a monorepo package. Uploading requires a repository where GitHub code scanning is available and a token with `security-events: write`.

## Pull-request report comments

The action can optionally publish the existing `cleanser pr-report` output as a GitHub pull-request comment. Enable `publish-pr-comment` on a `pull_request` workflow and grant the workflow `issues: write`:

```yaml
name: Cleanser pull request report

on: [pull_request]

permissions:
  contents: read
  issues: write

jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: EverlastingUc/Cleanser@main
        with:
          node-version: "22"
          project-directory: "."
          publish-pr-comment: "true"
```

When publishing is enabled, Cleanser fetches missing history for shallow checkouts, resolves the base to a single commit and runs `pr-report --base=...`. It creates one `github-actions[bot]` comment, then updates that same comment on later runs instead of posting duplicates. The report is read-only; it does not modify project files. Comments larger than 60,000 characters are rejected rather than truncated.

This option only supports `pull_request` events. Fork pull-request workflows normally receive a read-only `GITHUB_TOKEN`, so they cannot publish comments without a separate trusted permission arrangement. Do not switch to `pull_request_target` just to grant write access while executing untrusted pull-request code.

## Inputs

| Input                | Default    | Description                                                               |
| -------------------- | ---------- | ------------------------------------------------------------------------- |
| `node-version`       | `22`       | Node.js version used to run Cleanser.                                     |
| `project-directory`  | `.`        | Project directory relative to the GitHub workspace. Useful for monorepos. |
| `cache-npm`          | `false`    | Cache npm downloads for the action lockfile.                              |
| `verify-formatting`  | `false`    | Verify deterministic output after checking formatting.                    |
| `publish-issue`      | `false`    | Maintain a bot-owned aggregate issue on default-branch pushes.            |
| `upload-sarif`       | `false`    | Upload SARIF results to GitHub code scanning.                             |
| `fail-on-findings`   | `false`    | Fail after reporting when analyzer findings exist.                        |
| `sarif-category`     | `cleanser` | Category assigned to this analysis.                                       |
| `publish-pr-comment` | `false`    | Publish or update a pull-request report comment.                          |

## Outputs

| Output         | Description                                           |
| -------------- | ----------------------------------------------------- |
| `has-findings` | `true` when the generated SARIF contains any results. |

For a monorepo, set `project-directory` to the package or application directory containing the Cleanser configuration and source files.

The action rejects absolute paths, traversal and symlinked project directories before installing runtime dependencies. It uses npm ci with lifecycle scripts disabled. Optional caching stores npm downloads keyed by the action lockfile. Each run still installs dependencies and runs a read-only check. Set `verify-formatting` to also run the formatter verification command. For reproducible workflows, replace the moving `@main` reference with a reviewed immutable commit SHA.

## Aggregate issue reporting

The optional `publish-issue` input defaults to `"false"`. Enable it only in a trusted default-branch push workflow with `contents: read` and `issues: write`. Run one such publisher per repository and serialize runs with workflow concurrency. After formatting succeeds, the action counts SARIF errors, warnings and notes, then creates or updates a single marked issue owned by github-actions[bot]. A clean analysis closes that issue. Identical counts cause no update. No finding messages, paths or source snippets are copied into the issue. Pull requests cannot trigger the publisher.

PR reports scope committed paths to the selected package. The analyzer reads the checked-out files, so use a clean checkout of the intended revision. The publisher leaves identical reports alone. A quoted marker inside another bot message is ignored. Multiple managed copies cause an explicit failure. Serialize publishing jobs for the same PR using workflow concurrency.

If issue publication fails, check repository access, enabled issues and token permissions. Rate-limit errors report a retry delay when GitHub supplies one. Rerun the workflow after that delay. Cleanser avoids retrying an ambiguous issue creation and refuses to select among multiple managed issues. Publication tests use local mock clients.
