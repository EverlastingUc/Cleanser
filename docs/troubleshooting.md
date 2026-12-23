# Troubleshooting

## The command is missing

Check `node --version` and `npm --version`. From the Cleanser checkout, run `npm ci` and `node src/cli.js --version`. If using the global command, run `npm link` from the checkout and confirm npm's global bin directory is on your PATH.

## Configuration is rejected

Run `cleanser doctor` from the project root. Check YAML indentation, supported settings, and the schema version. Compare with a fresh configuration generated in a temporary directory. Avoid overwriting an existing configuration while diagnosing it.

## Files are skipped

Inspect the include and exclude patterns, supported formats, and approval decisions with `cleanser status`. A declined file may require an explicit approval before automatic formatting. Syntax errors can also prevent safe formatting.

## Check returns a failure

Run `cleanser preview` to inspect formatting differences. A nonzero check result is useful in CI because it signals that the project needs attention. Review diagnostics before applying changes.

## Editor behavior differs from the terminal

Confirm the editor opened the intended project root and loaded the same configuration. Review the Cleanser output channel and reload the extension after updating it. Check save-trigger and approval settings.

## Recover a change

Inspect `cleanser history --help` and `cleanser undo --help` before restoring. Preserve any newer edits and review the selected run before confirming a write.

## Report a problem

Include the Cleanser and Node versions, operating system, command, and a minimal sanitized example. Remove secrets and private source before posting logs. See [support](../SUPPORT.md).
