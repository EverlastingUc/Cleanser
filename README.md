# Cleanser

**Deterministic formatting and static analysis, with safety-first project cleanup.**

Cleanser is a Node.js tool for formatting supported project files and inspecting code without intentionally changing program logic. Safe mode uses syntax and source checks to reduce the risk of changes to identifiers, comments, strings, public APIs, and program behavior. Write operations create backups and include safeguards against unsafe or interrupted changes.

> **Project status:** Active development. The current version is 0.1.0; APIs and behavior may change before the first stable release.

## Development phases

Cleanser uses a ten-level difficulty scale, from Beginner to Extreme. See the [release roadmap](ROADMAP.md) for the current completion gates and [PHASES.md](PHASES.md) for historical development notes.

## Analysis and recovery

See [analysis and recovery](docs/analysis-and-recovery.md) for the symbol graph, offline language checks, rule approvals, versioned rule packs, historical trends and verified run-level undo/redo. The [feature catalogue](feature-catalogue.json) tracks the remaining work. The project is still in development.

## What it includes

- **CLI workflows** for cleaning, checking, analyzing, auditing, reporting, security checks, dependency graphs, metrics, and cleanup scoring.
- **Multi-language formatting** through Prettier and its language plugins; see the [formatter support matrix](docs/formatter-support.md).
- **JavaScript and TypeScript analysis** with configurable rules and presets.
- **Safety controls** including read-only checks and previews, backups, path protections, syntax-error handling, and guarded writes.
- **Git integration** for working-tree checks and dedicated formatting commits.
- **GitHub Actions** through a reusable read-only formatting-check action; see [GitHub Actions](docs/github-action.md).
- **GitLab CI and Bitbucket Pipelines** starter generators; see [CI integrations](docs/ci-integrations.md).
- **VS Code integration** for formatting, previews, safe fixes, and workspace cleanup.
- **Extensibility** through a [custom plugin API](docs/plugin-api.md) and [custom language adapters](docs/language-adapters.md).
- **Reports and diagnostics** in formats including JSON, Markdown, CSV, HTML, and SARIF where supported by the relevant command.

See the [CLI quick reference](docs/cli-reference.md) for commands and configuration examples.

## Requirements

- Node.js **20.11.0 or newer**
- npm
- Git is required only for Git-related workflows.

## Get started

Clone the repository and install its dependencies:

```bash
git clone https://github.com/EverlastingUc/Cleanser.git
cd Cleanser
npm install
```

Initialize Cleanser in a project:

```bash
node /path/to/Cleanser/src/cli.js init
```

Or, when running from this repository:

```bash
node ./src/cli.js --help
node ./src/cli.js init
node ./src/cli.js check
node ./src/cli.js clean
```

Run `check` first to inspect formatting without writing changes. Review the generated project configuration before running `clean`.

## Automatic formatting with file approvals

Run `cleanser watch` in a terminal to format approved files when they are saved.
Manage decisions with `cleanser approve <file>`, `cleanser decline <file>` and
`cleanser status`. See [file approvals](docs/file-approvals.md) for configuration,
editor behavior and safety details.

## Development

Run the test suite:

```bash
npm test
```

Run the type checks separately:

```bash
npm run test:types
```

Other available scripts include `npm run test:coverage`, `npm run benchmark`, and `npm run profile`.

## Safety model

Cleanser is designed to format source code, not refactor its meaning. Its default configuration keeps cleanup transformations that could alter program behavior disabled. Always review a preview and keep your project under version control before applying changes.

A clean formatting result or analysis score is **not** a guarantee that code is correct, secure, or bug-free.

## License

[MIT](LICENSE) © 2026 Everlasting
