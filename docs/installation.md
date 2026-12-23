# Installation

## Requirements

Use Node.js 20.11 or newer and npm. Git is needed to clone the source. VS Code 1.90 or newer is required for the extension.

## Install from source

```sh
git clone https://github.com/EverlastingUc/Cleanser.git
cd Cleanser
npm ci
node src/cli.js --version
```

To make the command available from other directories, run `npm link` from the checkout. You may need to configure npm's global prefix if your system restricts global writes.

```sh
npm link
cleanser --help
```

Without linking, invoke `node /path/to/Cleanser/src/cli.js` using the actual checkout path.

## First project

From the project directory, initialize only if no configuration exists:

```sh
cleanser init
cleanser doctor
cleanser preview
cleanser check
```

Review the preview before using `cleanser clean`, which can write files. See [usage](usage.md) for the workflow and [configuration](configuration.md) for settings.

## Remove the link

Run `npm unlink -g cleanser` to remove the global link. Your checkout and project configuration remain on disk.
