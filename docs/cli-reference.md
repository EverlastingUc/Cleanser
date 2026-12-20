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
