# Changelog

All notable user-facing changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases follow
[Semantic Versioning](VERSIONING.md).

## [Unreleased]

### Added

- Local CLI workflows for formatting, analysis, previews, reports and recovery.
- File approvals and a terminal watcher for controlled automatic formatting.
- Editor integrations through VS Code and the Language Server Protocol.
- Offline language checks, project inspection and configurable analysis rules.
- GitHub Actions integration and CI starter generation.
- Contributor, security, release and project architecture documentation.

### Safety

- Formatting uses language-specific verification where supported and records
  backups for guarded writes.
- Analysis findings are advisory unless an explicitly authorized operation
  applies a supported fix.

The package currently declares version 0.1.0. Release entries will be dated
when a version is published.
