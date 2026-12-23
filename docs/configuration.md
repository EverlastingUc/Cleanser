# Configuration

Cleanser reads project settings from `.cleanser.clns`. The file uses YAML and a top-level `cleanser` mapping. Start with `cleanser init` to generate the current defaults.

## Example

```yaml
cleanser:
  version: 1
  enabled: true
  mode: safe
  trigger: onSave
  analysis:
    preset: recommended
    rules: {}
  formatting:
    indentation: 2
    normalize_line_endings: preserve
    quote_style: double
    semicolons: always
```

## File selection and approvals

Use `files.include` and `files.exclude` for project-relative patterns. Explicit approval entries can control automatic formatting.

```yaml
cleanser:
  version: 1
  approvals:
    src/index.js: APPROVE
    src/generated.js: DECLINE
```

See [file approvals](file-approvals.md) for matching and editor behavior. Review effective settings with `cleanser config` and validate setup with `cleanser doctor`.

## Safety and overrides

Safe mode preserves program behavior and keeps destructive cleanup disabled. Project overrides can apply settings to selected paths. Use the generated configuration as the reference for supported keys and defaults. Invalid or unsupported settings should be resolved before writing files.

See [formatter support](formatter-support.md) for language formatting information and [adoption](adoption.md) for introducing Cleanser to an existing project.
