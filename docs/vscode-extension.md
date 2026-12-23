# VS Code extension

The extension exposes formatting previews, analysis, and workspace commands in VS Code.

## Build and install locally

From a Cleanser checkout with dependencies installed, run:

```sh
npm ci
npm run vscode:package
```

Install the generated VSIX through **Extensions: Install from VSIX** in the command palette, or run `code --install-extension` with the generated file path. Review the packaging output for its filename.

## Project workflow

Open the project folder, initialize its configuration with the CLI if needed, and use the command palette to find commands beginning with **Cleanser:**. Start with the current-file preview before applying changes.

The extension respects project settings and file approvals. Save-triggered formatting depends on the configured trigger and approval policy. See [file approvals](file-approvals.md) and [configuration](configuration.md).

## Development

Open the Cleanser checkout in VS Code and use the extension development launch configuration if available. Review the extension output channel for errors. For other editors, see [LSP clients](lsp-clients.md).
