# Formatter Support and Configuration Precedence

This document describes the formatter capabilities registered in Cleanser's current source tree. A file extension being supported for formatting does **not** mean that Cleanser performs semantic static analysis for that language.

## Supported file extensions

The following extensions use Prettier or a bundled Prettier plugin:

| Language or format | Extensions                              | Formatter                                   |
| ------------------ | --------------------------------------- | ------------------------------------------- |
| JavaScript         | `.js`, `.mjs`, `.cjs`                   | Prettier built-in parser                    |
| JSX                | `.jsx`                                  | Prettier built-in parser                    |
| TypeScript         | `.ts`, `.mts`, `.cts`                   | Prettier built-in parser                    |
| TSX                | `.tsx`                                  | Prettier built-in parser                    |
| HTML               | `.html`                                 | Prettier built-in parser                    |
| CSS                | `.css`                                  | Prettier built-in parser                    |
| SCSS               | `.scss`                                 | Prettier built-in parser                    |
| JSON               | `.json`                                 | Prettier built-in parser                    |
| JSON with comments | `.jsonc`                                | Prettier built-in parser                    |
| YAML               | `.yaml`, `.yml`                         | Prettier built-in parser                    |
| Markdown           | `.md`                                   | Prettier built-in parser                    |
| Vue                | `.vue`                                  | Prettier built-in parser                    |
| TOML               | `.toml`                                 | `prettier-plugin-toml`                      |
| XML                | `.xml`                                  | `@prettier/plugin-xml`                      |
| SVG                | `.svg`                                  | `@prettier/plugin-xml` using its XML parser |
| SQL                | `.sql`                                  | `prettier-plugin-sql`                       |
| Svelte             | `.svelte`                               | `prettier-plugin-svelte`                    |
| Astro              | `.astro`                                | `prettier-plugin-astro`                     |
| Shell              | `.sh`, `.bash`, `.zsh`, `.ksh`, `.bats` | `prettier-plugin-sh`                        |
| PowerShell         | `.ps1`, `.psm1`, `.psd1`                | `prettier-plugin-powershell`                |
| Java               | `.java`                                 | `prettier-plugin-java`                      |
| PHP                | `.php`                                  | `@prettier/plugin-php`                      |

The accepted-extension registry is maintained in `src/cleaner.js`. Plugin-backed parsers are registered there explicitly. The other listed extensions are passed to Prettier using the file path so that Prettier can select its built-in parser.

## Grammar-based whitespace cleanup

| Language | Extensions                    |
| -------- | ----------------------------- |
| Python   | `.py`                         |
| C        | `.c`                          |
| C++      | `.cpp`, `.cc`, `.cxx`, `.hpp` |
| Rust     | `.rs`                         |
| C#       | `.cs`                         |
| Go       | `.go`                         |
| Ruby     | `.rb`                         |
| Swift    | `.swift`                      |
| Kotlin   | `.kt`                         |
| Dart     | `.dart`                       |
| Lua 5.3  | `.lua`                        |

These languages use conservative whole-file trailing-space cleanup. Parsed tokens and positions are checked again after cleanup, or the parsed tree is compared for Lua. Invalid inputs are refused. There is no reindentation, range editing, compiler invocation, or general type checking for these languages. They are included in new configurations. Existing explicit include lists must add the desired globs.

The local parser also supplies syntax diagnostics, named declarations and literal-condition findings for the table above plus Java and PHP. It has a 2 MiB input limit per source file. Grammar versions may reject newer syntax. Java and PHP retain their original Prettier formatting paths. The JavaScript and TypeScript engine has broader analysis coverage.

## Formatting versus semantic analysis

The current AST-based project analyzer is intentionally narrower than the formatter registry. Its semantic-analysis extension set is:

`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, and `.cts`.

For other supported formats, Cleanser can perform formatting and the applicable formatter verification, but the JavaScript/TypeScript analysis rules are not automatically available. Do not describe formatter acceptance as full language-semantic support.

## Configuration file selection

A project must contain exactly one Cleanser configuration file at the selected project root:

- `.cleanser.clns` for the YAML-based configuration format.
- `.cleanser.json` for the JSON configuration format.

Keeping both files is an error because it would make the effective project configuration ambiguous. Run `cleanser init` to create the default `.cleanser.clns` file. Cleanser does not silently combine two root configuration files.

A configuration can use `extends` to inherit another relative configuration file inside the project root. Inherited files are merged from parent to child; child values override parent values. Inheritance cycles, paths that escape the project, and symlinked configuration paths are rejected.

## Effective formatting precedence

For a given file, Cleanser resolves formatting settings in this order:

1. **Built-in defaults.** The default configuration defines indentation, quote style, semicolons, line-ending preservation, safe mode, file inclusion, and related defaults.
2. **Root Cleanser configuration.** Values in `.cleanser.clns` or `.cleanser.json` replace the corresponding defaults. Inherited configuration is resolved before the child configuration.
3. **EditorConfig cascade.** Cleanser reads applicable `.editorconfig` files from the project directory and its ancestors. Ancestor settings are applied first; more-local files and later matching sections override earlier values. A `root = true` boundary stops the search above that EditorConfig file.
4. **File-pattern overrides.** Matching entries in the Cleanser `overrides` array are applied in declared order after EditorConfig. Later matching overrides can replace earlier values for the same file.

The effective per-file values are resolved by `resolveFileConfig` in `src/cleaner.js`. EditorConfig can contribute indentation style/size, tab width, end-of-line convention, maximum line length, and final-newline behavior where supported by Cleanser's mapping.

## Formatting option mapping

| Cleanser setting                    | Effective formatter behavior                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| `formatting.indentation`            | Prettier `tabWidth`                                                            |
| `formatting.use_tabs`               | Prettier `useTabs`                                                             |
| `formatting.print_width`            | Prettier `printWidth`                                                          |
| `formatting.normalize_line_endings` | Prettier `endOfLine`; `preserve` detects the source file's current line ending |
| `formatting.quote_style`            | Prettier `singleQuote`                                                         |
| `formatting.semicolons`             | Prettier `semi`                                                                |
| Fixed formatter policy              | `trailingComma: "all"`                                                         |

EditorConfig's `insert_final_newline = false` removes trailing newline characters after formatting. Cleanser does not map every EditorConfig property to a Prettier option; only properties explicitly handled by `src/editorconfig.js` and `src/cleaner.js` affect the formatting result.

## Safe workflow

Use `cleanser check` or `cleanser preview` to inspect changes without writing. Use `cleanser clean` only after reviewing the result. Cleanser's safe workflow includes syntax checks, source-equivalence verification where supported, backup and guarded-write behavior; formatter or AST verification does not constitute proof that a program is correct.
