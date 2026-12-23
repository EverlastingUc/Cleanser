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

All languages in this table support conservative whole-file trailing-space cleanup. Invalid inputs are refused. Range editing is unavailable. Existing explicit include lists must add the desired globs.

### C, C++, Rust and Go

Cleanser uses bundled grammars for offline block indentation and spacing around supported assignment and binary operators. It keeps line boundaries, honors the configured indentation width and checks the parsed structure, token text and token rows again before accepting edits. Lines containing strings, comments, macros and selected C-family call arguments are protected. Conditional preprocessing, definitions, continuations and location-sensitive constructs can disable layout changes. This formatter does not reflow long lines, reorder declarations or reproduce a native style guide.

The analyzer checks direct primitive initializers and explicit returns with the `incompatible-literal` rule. For example, a Rust boolean initialized with an integer receives a warning. C and C++ checks focus on string literals assigned or returned as numeric primitives. Pointer declarations, inferred types, aliases, conversions, shadowed built-in names and custom types require compiler review. Warnings are advisory and never change source.

Run `cleanser verify --compiler --format=json` in a trusted project for standalone compiler checks of the original and formatted inputs. Install GCC or Clang for C and C++, rustc for Rust 2021 libraries, or Go with its local compiler. No compiler runs during ordinary formatting or analysis. Compiler failures identify the failing phase and include a file, line and column when recognized. A missing compiler is reported separately. Checks use temporary standalone files with no project build, dependency fetching or execution of emitted code. Local headers, external crates, imported Go packages and project build flags can make standalone verification unavailable or produce compiler errors. Compiler output comparison can also detect differences in emitted source locations.

The local parser also supplies syntax diagnostics, named declarations and literal-condition findings for the table above plus Java and PHP. It has a 2 MiB input limit per source file. Grammar versions may reject newer syntax. Java and PHP retain their original Prettier formatting paths. The JavaScript and TypeScript engine has broader analysis coverage.

## Formatting versus semantic analysis

The current AST-based project analyzer is intentionally narrower than the formatter registry. Its semantic-analysis extension set is:

`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, and `.cts`.

TOML, XML and SVG have separate syntax validation described below. Other supported formats can receive formatting and applicable formatter verification, but JavaScript/TypeScript analysis rules are not automatically available. Do not describe formatter acceptance as full language-semantic support.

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
3. **EditorConfig cascade.** Cleanser reads applicable `.editorconfig` files from the project, its ancestors and nested directories. Ancestor settings are applied first; more-local files and later matching sections override earlier values. A `root = true` boundary stops inheritance above that file. `unset` removes an inherited property. Numeric brace ranges are supported up to 1,001 values.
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

The supported encoding is UTF-8. Source files containing malformed UTF-8 bytes are refused. An effective `charset` setting other than
`utf-8` or `unset` is rejected instead of silently converting file contents.

## Safe workflow

Use `cleanser check` or `cleanser preview` to inspect changes without writing. Use `cleanser clean` only after reviewing the result. Cleanser's safe workflow includes syntax checks, source-equivalence verification where supported, backup and guarded-write behavior; formatter or AST verification does not constitute proof that a program is correct.

## Offline TOML and XML validation

`cleanser analyze` validates TOML, XML and SVG files included by the project configuration. VS Code and the language server report the same diagnostics for saved files and unsaved editor text. Use `cleanser analyze --format=json` for locations and rule IDs. `syntax-error` and `toml-duplicate-key` can be configured through the normal analysis rules and per-file overrides. Analysis never rewrites these documents.

TOML validation uses the bundled Tombi parser with configuration discovery and schema resolution disabled. It checks syntax and duplicate keys, including tables and inline tables. It does not validate a project-specific schema or perform application-level checks. TOML formatting is verified through the formatter AST.

XML and SVG use a strict streaming parser with namespace and duplicate-attribute checks. XML 1.0 with UTF-8 declarations is supported. All DOCTYPE declarations are rejected, including internal subsets, so external entities and DTDs are never fetched. Predefined and numeric entities, comments, CDATA and processing instructions are supported. XML nesting is limited to 256 elements and both data formats are limited to 2 MiB for analysis and formatting. XML formatting is verified against an event stream that preserves text and whitespace inside elements. This conservative check can refuse otherwise harmless changes.

These checks establish document syntax and selected structural constraints. They do not validate XML schemas, SVG rendering, or application-specific meanings.

## Svelte and Astro analysis

Cleanser formats Svelte and Astro offline and exposes component diagnostics through
the CLI, VS Code and LSP. Svelte uses the bundled compiler for syntax errors and
compiler warnings. Astro uses its parser and TypeScript syntax parsing for
frontmatter. The component-raw-html rule flags Svelte {@html} and Astro
set:html for review. component-hydration flags selected Astro client directives
on HTML elements and conflicting directives on components.

These diagnostics respect analysis rule settings and file overrides. They never
rewrite component source. Analysis is limited to 2 MiB per component and 100
findings per file. Cleanser does not resolve framework types, execute project
code or guarantee that raw HTML is unsafe. Astro template expressions and
project-specific integrations may require the framework's own checker.

## Language group analysis and formatting

Java, C#, Kotlin, Python, PHP, Ruby and Lua use bundled offline parsers for
syntax, declarations and literal-condition review. Java and PHP retain their
Prettier formatters. C# and Kotlin have guarded block indentation and operator
spacing. Python and Ruby have guarded operator spacing and trailing whitespace
cleanup, with existing indentation preserved. Lua 5.3 supports binary spacing
and trailing whitespace cleanup. Cleanser compares parsed tokens or trees
before accepting these edits. Explicit primitive annotations and returns are
reviewed for incompatible literals in Java, C#, Kotlin, Python and PHP.
Python, Ruby and PHP direct dynamic execution calls and Lua code loading are
review candidates. These checks do not resolve project types or prove a call
refers to a built-in function.

SQL analysis uses the bundled MySQL grammar and reviews wildcard projections
and updates or deletes without a WHERE clause. Other SQL dialects and schema
resolution require separate tools. Shell analysis uses the bundled dialect
parser and reviews eval when the shared Bash grammar can also parse the file.
PowerShell reviews Invoke-Expression and literal conditions using the bundled
formatter parser. This parser is permissive and cannot replace native
PowerShell syntax validation. Shell formatting verification compares canonical
formatter output because command nodes are opaque to ordinary AST comparison.
It does not prove runtime equivalence. No scripts are executed by analysis.

These diagnostics are available in CLI and editor analysis and respect rule
settings. Parsing is limited to 2 MiB per file. Dynamic calls, custom types,
macros, dialect extensions and project-wide type checking may require native
toolchains. Review findings never rewrite source automatically.

## Swift and Dart

Swift and Dart use the bundled grammar for offline syntax, declaration and
literal-condition inspection. The incompatible-literal rule reviews explicit
primitive annotations and return types when the syntax establishes them.
Guarded formatting handles supported brace blocks and operator spacing while
preserving protected strings and comments. Parsed token and row comparisons
verify the generated edits, and repeated formatting is checked for stability.

These checks run in the CLI and editor workflows and honor rule settings and
file approvals. They do not resolve project types, run native compilers, or
provide complete swift-format or dart format style parity. Unsupported grammar
or ambiguous syntax may require the native toolchain.
