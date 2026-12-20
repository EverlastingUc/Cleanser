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
