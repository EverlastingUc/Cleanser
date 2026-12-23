# Contributing to Cleanser

Contributions should keep formatting deterministic, preserve source behavior and
make failures understandable. Review the [architecture](ARCHITECTURE.md) and
[security policy](SECURITY.md) before changing code that writes files or runs
external tools.

## Set up a checkout

1. Install Node.js 20.11 or newer and Git.
2. Fork the repository if you do not have write access, then clone your fork.
3. Run `npm ci` from the repository root.
4. Run `npm test` and `npm run check` to establish a baseline.

Create a focused branch for your change, for example `fix/approval-paths` or
`feature/new-rule`. Keep unrelated edits out of the change. Never commit
credentials, generated packages, dependency directories or local backup data.

## Make and verify changes

- Add regression tests for the behavior you change, including invalid input and
  relevant safety boundaries.
- Keep formatter writes guarded and preserve file and rule approval policies.
- Update the CLI reference, configuration examples and relevant guides when
  behavior changes. Add a short entry under Unreleased in [CHANGELOG.md](CHANGELOG.md).
- Run `npm test`, `npm run check`, `npm run roadmap:check` and
  `npm run docs:api:check`. Run `npm run test:types` for public type changes.
- If changing the VS Code integration, also run `npm run vscode:package` and
  inspect the extension in a trusted test workspace.

## Submit a pull request

Push your branch to your fork and open a pull request targeting `main` in the
upstream repository. Describe the problem, implementation, safety implications
and verification results using the pull request template. Include reproduction
steps for bug fixes. Explain any skipped checks and request review from the
maintainer. Keep discussions focused on the change.

Use concise commit messages such as `fix: preserve approval paths`. The
maintainer decides how changes are merged. See [GOVERNANCE.md](GOVERNANCE.md)
for decision responsibilities.

## Reporting problems

Use the issue templates for reproducible bugs, documentation gaps and feature
requests. Report suspected vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).
