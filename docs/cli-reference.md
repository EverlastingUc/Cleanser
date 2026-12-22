# CLI quick reference

Run commands from the project root after `cleanser init`.

| Command                          | Effect                                                        |
| -------------------------------- | ------------------------------------------------------------- |
| `cleanser check`                 | Check formatting without writing                              |
| `cleanser preview`               | Show proposed formatting changes                              |
| `cleanser clean`                 | Format eligible files using configured safety controls        |
| `cleanser analyze --format=json` | Report findings as JSON                                       |
| `cleanser explain unused-import` | Explain a rule and its configured severity                    |
| `cleanser verify`                | Check deterministic, idempotent, source-preserving formatting |
| `cleanser doctor`                | Inspect configuration and project setup                       |
| `cleanser api-docs`              | Print Markdown for the public TypeScript declarations         |
| `cleanser ci init gitlab`        | Create a GitLab starter file                                  |
| `cleanser ci init bitbucket`     | Create a Bitbucket starter file                               |

Use `cleanser COMMAND --help` for command options. Checks can return a nonzero exit code when formatting is needed or an error occurs. CI starters refuse to replace an existing file.

## Configuration example

```yaml
cleanser:
  version: 1
  trigger: onSave
  analysis:
    preset: recommended
    rules:
      unused-import: warning
  rule_approvals:
    object-shorthand: APPROVE
```

Keep the configuration in `.cleanser.clns`. Use `cleanser config` to inspect effective settings. A rule approval mapping restricts automatic rule fixes to explicitly approved rules. File approvals for the watcher are configured separately.

## Generate API reference

```sh
cleanser api-docs > cleanser-api.md
```

The command prints the exported declarations for the plugin and language adapter APIs. Review the trust limitations in [the plugin guide](plugin-api.md) before executing custom modules.

## Read and edit configuration

```sh
cleanser config get formatting.indentation
cleanser config set formatting.indentation 4
cleanser config set formatting.quote_style single
cleanser config set analysis.rules.unused-import warning
cleanser config set mode aggressive
cleanser config set enabled false
cleanser config set enabled true
cleanser config set files.include '["src/**/*.ts"]'
cleanser config set safety.maximum_changed_files 10
```

The supported keys are `formatting.indentation`, `formatting.quote_style`,
`formatting.semicolons`, `formatting.normalize_line_endings`,
`analysis.preset`, and `analysis.rules.<rule-id>`. Values are validated before
the root configuration is replaced. YAML comments are retained. Setting an
inherited value writes an override in the root configuration. File-specific
overrides and EditorConfig settings can still affect individual files.

## Regression checks

Run `cleanser regression --baseline=ci --create` once in a fixed fixture project. Review and commit the resulting `.cleanser-regression.ci.json` with the fixture. Run `cleanser regression --baseline=ci --format=json` in CI from that same directory. It exits with code 1 for a missing baseline, a mismatch or an error. The default name is `default`. Use 1 to 48 lowercase letters, digits, underscores or hyphens, starting with a letter or digit.

Each baseline records file paths, formatted output digests and ordered diagnostic signatures with rule IDs, severity, coordinates and message hashes. Source text and message bodies are excluded. Added and removed files, formatting changes and diagnostic differences are reported separately. Keep the same fixture, tool version and configuration when comparing repeated runs. Platform line endings can affect results.

Creation uses the project lock, honors protected paths and requires a filesystem supporting hard links. Creation fails if the name exists. Choose a new name for a new reference and retain earlier baselines for historical comparisons. Baselines are limited to 16 MB and excluded from normal formatting. Their integrity digest detects accidental changes. It does not authenticate the author.

## Local playground

Run `cleanser playground` from a configured project and open the printed loopback URL. Choose a language and project settings or a temporary indentation and quote preset. Format shows the result, a unified diff and formatting diagnostics. Reset restores the JavaScript sample and clears stale previews. Input and output use labeled text areas. The status region announces updates and the changes panel supports keyboard scrolling.

The playground accepts JSON requests up to 1 MB and formatted text up to 2 MB. It checks syntax for JS/TS, TOML and XML and uses formatter errors for other supported languages. It does not evaluate submitted programs, change configuration or write the sample to disk. Requests from other browser origins are rejected. Stop it with Ctrl+C.

For a public demonstration, distribute the local launcher and sample project. Hosting would require a separately reviewed service with authentication, TLS, request quotas, isolated workers, time and memory limits, and disabled request-body logging. Keep this server bound to loopback. No deployment is included.

## Configuration migration and diagnostics

`cleanser config migrate --to-version=1` explicitly upgrades the supported legacy
v0/unversioned nested schema to v1. It validates the complete proposed effective
configuration before atomically replacing the original, preserves YAML comments
and approval decisions, and refuses unknown versions, invalid settings or stale
source. Normal loading does not accept explicit v0 documents. Format migration
between YAML and JSON remains available via `--to=clns` or `--to=json`.

Run `cleanser config diagnose` for machine-readable syntax and validation
diagnostics, including source offsets and a proposed repair when a misspelled
key can be corrected and the resulting full configuration validates.
Open the root configuration in an LSP client for versioned diagnostics and
quick fixes; unsaved configuration is checked virtually rather than applied.

## Sharing configuration and rule packs

`cleanser config share` prints a portable v1 layer containing effective
analysis, formatting and file overrides. Save it in a project-controlled
file such as `team.clns` and reference it from the root configuration.
Project-specific approvals, enabled state and safety policies are not
exported. Local inheritance supports a single path or an ordered list:

```yaml
cleanser:
  version: 1
  extends: [team.clns, .cleanser-imports-1.0.0.clns]
  formatting:
    indentation: 4
```

Later layers override earlier layers; the project root overrides all parents.
Rule maps merge, and file overrides remain ordered. Up to eight unique parents
per file, 16 levels and 32 total layers are supported. All inherited files
must be local regular files within the project root. Remote URLs,
traversal and symlinks are not resolved. Share reviewed layers through your
team's repository or packaging process.

```sh
cleanser packs list
cleanser packs export imports > imports-pack.json
cleanser packs publish team 2.0.0 > team-pack.json
cleanser packs inspect team-pack.json
cleanser packs import team-pack.json
```

The output of publish/export is a versioned, checksummed declarative rule
bundle. Import validates the schema, rule IDs, severities and digest and
creates a version-pinned configuration layer without replacing existing files.
Add the printed layer to `extends` explicitly. The digest detects corruption,
not publisher authenticity. A hosted catalogue, remote distribution and
automatic updates are not included. No plugin code is executed by pack commands.

## Package workspaces and bounded analysis

```sh
cleanser workspace list
cleanser workspace analyze
cleanser workspace audit
cleanser analyze --changed --cache
cleanser analyze --bounded --format=json
```

Workspace commands read the npm root manifest's workspace glob list and
independently inspect declared packages with package-local Cleanser config.
Nested declared package directories are excluded from their parents.
Missing, disabled or invalid package config is reported, not silently replaced.
The workspace commands are read-only; results are relative to each package.
Cross-package alias resolution and non-npm workspace formats are not supplied.

The opt-in persistent analysis cache reuses complete unchanged findings and
per-file dependency references keyed by source content. Changed scans still
read file metadata and content for safe hashing and rebuild edge resolution
from the current file inventory, but unchanged graph syntax is not reparsed.
See [Performance budgets](analysis-and-recovery.md#performance-budgets) for
limits, cache invalidation and worker isolation details.

## Editor and extension commands

Generate JetBrains, Neovim or Sublime Text settings using
`cleanser editor setup jetbrains`, `cleanser editor setup neovim` or
`cleanser editor setup sublime`. Install a new Neovim/Sublime snippet
exclusively into an existing chosen directory via
`cleanser editor install neovim --directory=/absolute/path` (or `sublime`).
No existing settings file is overwritten.

```sh
cleanser extension scaffold plugin team
cleanser extension list
cleanser extension inspect .cleanser-extensions/team.cleanser-extension.json
cleanser extension seal .cleanser-extensions/team.cleanser-extension.json
cleanser analyze --trust-plugin=.cleanser-extensions/team.cleanser-extension.json
cleanser adapter project --trust-adapter=sample.mjs
cleanser adapter project --trust-adapter=sample.mjs --apply
```

Extension manifests are explicitly trusted by path. Discovery and sealing
do not execute any module. Project adapter writes require explicit per-file
APPROVE decisions and verified idempotent output. See the
[plugin API](plugin-api.md), [language adapter guide](language-adapters.md)
and [editor client guide](lsp-clients.md).
