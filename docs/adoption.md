# Adopting Cleanser

Run `cleanser init` to create the default configuration. Use
`cleanser clean --dry-run` to preview formatting without writing, and
`cleanser analyze --changed-only --format=json` to inspect changed files.
`--changed-only` is an alias for `--changed`. Use `cleanser undo` with the
backup or run arguments shown by `cleanser undo --help` to restore changes.

## Ignoring files and findings

Create a root `.cleanserignore` with one root-relative glob per line.
Blank lines and lines starting with `#` are ignored. A pattern without
a slash matches a name at any depth. A trailing slash matches a directory
and its contents. Supported wildcards are `*`, `**` and `?`.
Negation and parent-directory traversal are rejected. Configuration exclusions
and built-in protected paths still apply.

```text
generated/
*.min.js
```

For JavaScript and TypeScript, put `// cleanser-ignore-next-line` on the
line before a finding. Append a rule ID to suppress only that rule, for
example `// cleanser-ignore-next-line hardcoded-password`. Review suppressions
carefully. File ignores also affect formatting.

## Baselines

Run `cleanser baseline` once to record existing built-in analyzer findings
in `.cleanser-baseline.json`. Subsequent analyze, report and security commands
suppress matching recorded findings, including JSON and NDJSON output.
The file contains hashes, not diagnostic messages. Matching includes path,
rule, line, column and message, so moving a finding can make it visible again.
Additional identical occurrences beyond the recorded count remain visible.
The command refuses to overwrite an existing baseline. Review and remove
the old file before intentionally creating a new one.

## CI and configuration

`cleanser hook install` installs the managed pre-commit hook. Existing hooks
are preserved. Use `cleanser hooks uninstall pre-commit` to remove it.
Analyze exits with status 1 for warnings or errors and 0 otherwise.
Use `--format=json` for machine-readable findings. Text output includes
locations and severity counts. Colors are enabled on terminals and can be
disabled with `NO_COLOR`.

Set `cleanser.analysis.preset` to `beginner`, `recommended`, `strict` or
`security`. Beginner disables default informational rules. Explicit rule
settings take precedence. `cleanser explain RULE` prints the rule description
and configured severity. The score command uses deterministic formatting and
finding counts. Duplicate and credential checks are heuristic and require
review. The bounded read cache validates file metadata within the process;
it does not persist analysis results between CLI invocations.
