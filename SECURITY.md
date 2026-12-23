# Security policy

Cleanser processes local source files and can write formatted output. Security
reports include path traversal, unsafe writes or recovery, unexpected command
execution, credential exposure and bypasses of approval controls.

## Supported versions

The current development line is `main` and the package version is 0.1.0.
Security fixes are evaluated against the current development line. Support
windows for future releases will be documented when those releases are made.

## Report a vulnerability

Use [private vulnerability reporting](https://github.com/EverlastingUc/Cleanser/security/advisories/new)
if it is enabled for this repository. Include the affected commit or version,
operating system, Node.js version, a minimal reproduction and the expected and
observed behavior. Remove secrets and personal data from reproductions.

If private reporting is unavailable, open a public issue asking the maintainer
for a private reporting channel without including vulnerability details. Avoid
posting exploit instructions, tokens or sensitive source in public issues.

## Safe operation

Review previews and keep a version-control backup before applying changes.
Treat custom plugins, language adapters and external compiler commands as
trusted code. See [file approvals](docs/file-approvals.md) and
[analysis and recovery](docs/analysis-and-recovery.md) for the safety model.
