# Cleanser

**Deterministic formatting and static analysis, with safety-first project cleanup.**

Cleanser is a Node.js tool for formatting supported project files and inspecting code without intentionally changing program logic. Safe mode uses syntax and source checks to reduce the risk of changes to identifiers, comments, strings, public APIs, and program behavior. Write operations create backups and include safeguards against unsafe or interrupted changes.

> **Project status:** Active development. The current version is 0.1.0; APIs and behavior may change before the first stable release.

## What it includes

- **CLI workflows** for cleaning, checking, analyzing, auditing, reporting, security checks, dependency graphs, metrics, and cleanup scoring.
- **Multi-language formatting** through Prettier and its language plugins; see the [formatter support matrix](docs/formatter-support.md).
- **Static analysis** for JavaScript and TypeScript with configurable rules and presets, plus [offline language and data-format checks](docs/formatter-support.md).
- **Framework and build inspection** for 16 ecosystems through the read-only project audit; see [supported checks](docs/analysis-and-recovery.md#framework-and-build-inspection).
- **Safety controls** including read-only checks and previews, backups, path protections, syntax-error handling, and guarded writes.
- **Git integration** for working-tree checks and dedicated formatting commits.
- **GitHub Actions** through a reusable read-only formatting-check action; see [GitHub Actions](docs/github-action.md).
- **GitLab CI and Bitbucket Pipelines** starter generators; see [CI integrations](docs/ci-integrations.md).
- **VS Code integration** for formatting, previews, safe fixes, and workspace cleanup.
- **Extensibility** through a [custom plugin API](docs/plugin-api.md) and [custom language adapters](docs/language-adapters.md).
- **Reports and diagnostics** in formats including JSON, Markdown, CSV, HTML, and SARIF where supported by the relevant command.

See the [CLI quick reference](docs/cli-reference.md) for commands and configuration examples and the [standalone command documentation](docs/site/index.html) for the generated reference.

## Requirements

- Node.js **20.11.0 or newer**
- npm
- Git is required only for Git-related workflows.

## Get started

Clone the repository and install its dependencies:

```bash
git clone https://github.com/EverlastingUc/Cleanser.git
cd Cleanser
npm ci
```

Run Cleanser from the directory containing the project you want to format:

```sh
node /absolute/path/to/Cleanser/src/cli.js init
node /absolute/path/to/Cleanser/src/cli.js check
node /absolute/path/to/Cleanser/src/cli.js preview
node /absolute/path/to/Cleanser/src/cli.js clean
```

Replace the path with your local checkout. Skip `init` when a Cleanser configuration already exists. Review the configuration and preview before applying changes. To use the shorter `cleanser` command, run `npm link` from the Cleanser checkout after installing dependencies.

The Cleanser repository is already configured. Run `npm run check` from its root to check its formatting, or try the [example projects](examples/README.md).

## Automatic formatting with file approvals

Run `cleanser watch` in a terminal to format approved files when they are saved.
Manage decisions with `cleanser approve <file>`, `cleanser decline <file>` and
`cleanser status`. See [file approvals](docs/file-approvals.md) for configuration,
editor behavior and safety details.

## Documentation and development

### Getting started

- [Installation](docs/installation.md)
- [Usage](docs/usage.md)
- [Configuration](docs/configuration.md)
- [VS Code extension](docs/vscode-extension.md)
- [Troubleshooting](docs/troubleshooting.md)

### Project maintenance

- [Architecture](ARCHITECTURE.md) and [architecture guide](docs/architecture.md)
- [Contributing](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md)
- [Security](SECURITY.md) and [support](SUPPORT.md)
- [Governance](GOVERNANCE.md), [versioning](VERSIONING.md) and [releasing](RELEASING.md)
- [Changelog](CHANGELOG.md)

### Reference

- [CLI reference](docs/cli-reference.md)
- [Analysis and recovery](docs/analysis-and-recovery.md)
- [Safe fixes and refactoring](docs/safe-fixes-and-refactoring.md)
- [Editor and Git integration](docs/editor-and-git.md)
- [LSP client setup](docs/lsp-clients.md)
- [Feature catalogue](feature-catalogue.json), [verification status](FEATURE-VERIFICATION.md) and [release roadmap](ROADMAP.md)
- [Historical development phases](PHASES.md)

Run the test suite:

```bash
npm test
npm run check
npm run roadmap:check
npm run docs:api:check
```

Run the type checks separately:

```bash
npm run test:types
```

Other available scripts include `npm run test:coverage`, `npm run benchmark`, and `npm run profile`.

## Safety model

Cleanser preserves source meaning during formatting. Analyzer fixes are separate, explicitly reviewed operations. Default cleanup settings disable transformations that could alter program behavior. Always review a preview and keep your project under version control before applying changes.

A clean formatting result or analysis score is **not** a guarantee that code is correct, secure, or bug-free.

## License

[MIT](LICENSE) © 2026 Everlasting

See [Adoption and CI](docs/adoption.md) for ignore files, baselines, presets and command aliases.
