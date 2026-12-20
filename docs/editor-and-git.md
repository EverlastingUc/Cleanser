# Language server and Git hooks

## Language server

Start it over stdio with `cleanser lsp`.

See [client-specific setup instructions](lsp-clients.md) for JetBrains IDEs, Neovim 0.11+, and Sublime Text.

- Diagnostics for supported analysis formats, including unsaved edits. See [language coverage](formatter-support.md). Results for outdated document versions are dropped.
- Quick fixes for findings that have a safe fix. The editor applies the returned versioned edit; the server never writes files.
- Document and range formatting, verified for source equivalence.
- Incremental document synchronization, multi-root workspaces, and best-effort request cancellation.

Limitations: each analysis pass reads the whole workspace after a 250 ms pause in typing, and a running analysis pass cannot be interrupted. Cancellation prevents a queued request from starting but does not preempt an operation already in progress. Files that do not exist on disk yet are not analyzed.

## Git hooks

`cleanser hooks status <pre-commit|pre-push>` reports whether a hook is absent, managed by Cleanser, or yours. It only inspects the hook file; it never runs or changes the hook.
