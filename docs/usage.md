# Using Cleanser

## Inspect before writing

Run commands from the project directory.

```sh
cleanser doctor
cleanser config
cleanser preview
cleanser check
cleanser analyze
```

The preview shows proposed formatting changes. Check reports formatting differences and may return a nonzero exit code when changes are needed. Analyze reports static findings.

## Apply approved formatting

```sh
cleanser status
cleanser approve path/to/file.js
cleanser decline path/to/other.js
cleanser clean
```

Review the [file approval guide](file-approvals.md) before enabling automatic formatting. Approval behavior depends on the project configuration. Clean can write files, so inspect the preview and keep backups or version control available.

## Automation and recovery

```sh
cleanser report --help
cleanser verify --help
cleanser history --help
cleanser undo --help
```

Use the command help for available options. Undo and restore can change files. Review the selected backup or run before confirming recovery.

See the [CLI reference](cli-reference.md) for command details and [CI integrations](ci-integrations.md) for automated checks.
