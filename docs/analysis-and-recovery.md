# Analysis, policy and recovery

## Explore code

Run these commands from a configured project directory.

```sh
cleanser symbols
cleanser analyze --format=ndjson
cleanser metrics --format=json
cleanser trends
cleanser trends --record
```

The symbols JSON connects JavaScript and TypeScript declarations, lexical scopes, references, calls, and class ancestry by numeric ID. IDs apply only to one report. Resolution uses included project sources in memory. The engine does not load external package code or project compiler plugins. A null call target is unresolved. A null caller is top-level. Anonymous functions with bodies get their own nodes. Last reference lines measure static text positions, not runtime lifetime. See the [language matrix](formatter-support.md) for additional grammars.

Use `cleanser graph --format=callgraph` for the Mermaid view of the same project calls. Static targets include imported aliases, callable destructured bindings, class methods, constructors, recursion and callbacks with a visible implementation. Multiple call sites share a Mermaid edge. Dotted edges indicate unresolved calls. This is a static view. Computed dispatch, runtime rebinding, external packages and dynamic overrides can differ. No application code is executed.

File scopes identify scripts and modules. Loop scopes, catch bindings, destructuring, block shadowing and function-scoped `var` declarations retain their compiler identity. Variables and parameters include declaration coordinates, an initializer location when present, assignment sites, last same-file reference and read/write roles. Closure capture and possible escape flags cover lexical captures, direct returns, arguments, exports and assignments. They are conservative indicators. An absent flag cannot prove that a value stays local. Offsets are zero-based UTF-16 positions. Lines and columns are one-based.

Symbol analysis stops with an error above 10,000 input files, 64 MB of source, 100,000 symbols or calls, 200,000 scopes or 500,000 combined references and ancestry visits. The programmatic `limits` option can lower these bounds.

With `analyze --format=ndjson`, stdout contains one finding per line. Built-in analysis emits in project path, source offset and rule order. Explicitly trusted plugins run next in file discovery order. Each write finishes before the next begins. Check stderr for a JSON summary or an error during analysis. A partial stream without the summary is incomplete. Warnings and errors produce exit code 1.

The compiler and dependency graph are indexed before the first finding. The stream retains a file of diagnostics at a time. It rejects more than 50,000 findings per file per phase or a serialized line above 2,000,000 bytes. These checks do not limit the memory used by parsers or trusted plugin code.

Metrics use up to two worker threads for 32 or more candidates on multi-core systems. Workers have a 256 MiB old-generation limit and a 60-second per-task timeout. These limits do not cap the entire process. The read-only syntax cache stores at most 64 trees, with at most 2 MiB of source in total and 256 KiB per entry. Type-checking programs have separate trees.

The default trends command reads the latest baseline without writing. The record option saves up to 200 time-stamped samples in `.cleanser-history/quality-v1.json`. Deltas are current minus previous. Samples include counts and scores only. Compare runs with matching configuration and project scope.

## Function control flow

Run `cleanser metrics --format=json` for each JavaScript or TypeScript
function's `controlFlowGraph`, or `cleanser graph --format=cfg` for Mermaid.
The graph covers the body of one function at a time. A nested function has
its own graph. Parameter initialization and interprocedural calls are outside
this view.

Each node has a graph-local ID, kind, label, zero-based UTF-16 `start` and
exclusive `end` offsets, and a `reachable` flag computed from entry. Synthetic
joins and continuation nodes use zero-width spans. Multiple copies of a
`finally` body share source spans and have different IDs. Use IDs to follow
edges and spans to correlate nodes with source. IDs are deterministic for
the same input and limits, and may change after edits.

A classic `for` loop separates initialization, testing and update. A
`continue` targets the update if present. Switch tests follow source order
and fallthrough goes directly to the next body, including when `default`
is in the middle. A transfer runs only the enclosing `finally` blocks it
leaves, from inside out. Normal flow, returns, throws and jumps resume at
their own destinations. A transfer in a `finally` block replaces the
pending completion. Explicit throws enter the nearest applicable handler.

Edges carry `from`, `to`, `kind` and `approximate`. Dotted Mermaid edges
mark estimates, such as a possible exception while evaluating an expression.
The graph's `approximate` flag and `limitations` list also identify unsupported
details such as iterator cleanup, async or generator suspension, implicit
resource disposal and dynamic scope. Expressions are treated as units.
The graph does not prove which conditions are true at runtime or authorize
deleting a statement. Check reachability across all copies of a source span.

Each function allows 4,000 nodes, 12,000 edges, 128 levels of statement
construction and 50,000 counted work units. The third argument to
`buildControlFlowGraph` can lower `maxNodes`, `maxEdges`, `maxDepth` or
`maxWork`. If a budget is exhausted, the graph reports `truncated: true`
and the limit name, with a single approximate `unknown` edge from entry
to exit. Do not infer reachability from a truncated graph.

## Data-flow inspection

`cleanser symbols` includes a versioned `dataFlow` JSON object with
function and top-level regions, control-flow node IDs and successors,
definitions, references, may-reaching-definition edges, syntactic alias
candidates, property writes, static call candidates, unresolved relationships
and limitations. Locations are project-relative. IDs refer to one report.

The analysis models explicit writes and merges across branches and loops with
a bounded fixed-point solver. Control flow covers try/catch/finally (any
statement in a `try` may throw to its handler; `return`, `break` and `continue`
run enclosing `finally` blocks), switch fallthrough, labeled `break` and
`continue`, and conditional writes (`&&`, `||`, `??`, `?:`, logical assignment,
optional chains and parameter or binding defaults). A conditional write adds a
definition without killing earlier ones. It distinguishes compiler symbols,
replays ordered events within statements, and excludes disconnected
control-flow nodes from reaching edges. A `hoisted-var` definition at region
entry represents the initial binding before its initializer; a later bare
`var` redeclaration is not another write. Lexical symbols distinguish loop
bindings and shadowed names, but temporal dead zones and per-iteration
closure lifetimes are not evaluated.

Heap flow is a bounded may-analysis. Property definitions and references
include `propertyPath`, an ordered list of exact string keys with `null`
representing an unknown suffix. Nested fields and names containing dots are
distinct. Allocation-site identities and field pointers are joined over the
CFG. An alias retains the object it held when its assignment occurred, even
if its original binding or its containing field is later replaced. An alias
created after a write can see that write; conditional aliases and branch joins
retain possible identities. Unknown keys are weak wildcard writes. Exact
unconditional writes to a single known slot can replace facts; loop regions
use weak heap updates to account for repeated allocations. Legacy syntactic
alias candidates and `viaAlias` definitions remain in the report, but heap
reaching edges depend on flow-sensitive possible addresses. `via: "heap"`
marks those edges. Allocation sites are not distinct runtime instances, object
literal initialization is represented by binding definitions rather than
individual field initialization, and arbitrary alias-producing expressions
and destructured object-value aliases are not fully modeled.

The `interprocedural` object adds call-site `argument-to-parameter` and
`return-to-caller` edges, per-function summaries (`parametersReachingReturn`,
`parametersMutated`, `parametersEscaping`, call-graph SCC and `recursive`),
flow-insensitive `capture` and `import` edges for cross-region binding and
property writes, and `unknown-call-effects` records. For included static
calls, possible captured reads are introduced at the call site and matched
to the callee's returned free variables. Possible captured writes appear as
conditional `capture-effect` definitions, with `capture-write` records
linking their original definition to the call-site definition. Such writes
precede later caller uses but do not kill other possible reaching definitions.
Transitive effects of static calls propagate through wrappers; captured
write dependencies are deliberately conservative. Flow-insensitive capture
edges remain for timing that cannot be proven (for example escaping closures
and callbacks). Summaries use a monotone fixed point over recursion and mutual
recursion. A callee that mutates an object parameter makes the call site a
conditional heap write on object-like arguments; assigning a new object to
the parameter itself is not a mutation of the caller's object. Unknown calls
may mutate or retain object-like arguments and method receivers and return
unknown values. Effects through arbitrary expressions and objects retained
by external code are not comprehensively modeled.

Targets are limited to included function implementations, direct function
bindings, constant aliases, namespace imports and immutable destructuring of
namespace or supported direct object literals. A compatible type alone is
insufficient; mutable aliases, callback parameters and general method dispatch
are unresolved. Default initializers contribute dependencies within the
callee; default evaluation is may-flow even for an explicitly supplied
argument. Rest and spread map to every feasible position under unknown spread
lengths.

Report schema version 1 retains existing fields. Call IDs now include both
start and end offsets (chained calls can share a start); treat them as opaque
report-local IDs. Argument edges include `argumentLocation` and `fromCalls`
for nested call results; literal arguments have no source reads. Return edges
include `fromReturns` for literal and expression returns, `capturedInputs`
for call-site captured reads affecting the result, and
`returnArgumentIndices` for the callee summary's possible argument dependencies
at this call site. Use the `call` ID to match arguments and returns. Parameter
and function summary nodes are shared across call sites, so simply traversing
all graph edges is not context-sensitive data-flow analysis. Neither static
calls nor absent effects establish runtime dispatch or purity. Detected
accessor accesses add a weak receiver wildcard mutation and mark the report
incomplete: the hidden getter/setter call and its arbitrary external effects
are not fully modeled. `this`, callbacks passed as values, tagged templates,
proxies and general dynamic property behavior remain outside precise analysis.
Exception paths and switch tests are conservative approximations. This is a
bounded static inspection feature, not a whole-program soundness guarantee.

Unsupported regions (classes, `with`) and malformed files are skipped with a
limitation. Limits include 500 regions, 4,000 CFG nodes and 5,000 definitions or
references per region, 64 solver iterations, 64 summary rounds, 50,000 total
nodes, definitions or references, 100,000 reaching edges, 100,000
interprocedural edges, 1,000 alias candidates, 10,000 calls, 250,000 intermediate
state entries per region, 50,000 interned heap facts per region, an eight-key
heap path depth (longer paths collapse to a wildcard), and 12,000,000 counted
work units. Total construction
limits include inactive potential definitions. Calls are reported from emitted
CFG regions so edges cannot point to omitted call sites. Incomplete results set
`stats.converged` to false; non-converged regions emit no reaching edges.
`interprocedural.converged` and `summaryRounds` describe summary convergence;
`truncated` marks an exhausted interprocedural edge budget. If the work budget
is exhausted before interprocedural analysis finishes, `failed` and empty edge
lists are returned. These are deterministic analysis limits, not a process-wide
memory or time guarantee. The programmatic
`analyzeDataFlow(program, { rootDir, limits })` helper accepts lower limits. No
project code is run and no automatic edits are offered.

## Authorize fixes by rule

```yaml
cleanser:
  rule_approvals:
    object-shorthand: APPROVE
    duplicate-import: DECLINE
```

When this mapping exists, only explicitly approved rules may contribute edits. An empty mapping denies all fixes unless inherited entries remain. Child decisions override parent entries. Unknown IDs and malformed decisions fail validation. This leaves diagnostic severities, the separate file approval policy, and manual confirmation requirements intact. Omitting this setting throughout the inheritance chain retains legacy behavior. Use `cleanser rules` for IDs.

## Redundant statements

The JavaScript and TypeScript analyzer reports `redundant-expression` for
standalone expressions whose evaluation is proven side-effect-free, including
literal arrays and objects, primitive constant operations, BigInt literals,
`void`, `typeof`, comma expressions and constant conditional branches. It
reports `redundant-return` for a bare return at the end of a function body.

Automatic fixes are restricted to function interiors. They preserve directive
strings and attached comments and retain a semicolon when removing an entire
statement could alter parsing or leave a required body missing. Script-level
expression results can be observable through evaluation APIs and remain
review-only. Calls, uncertain reads and object coercion are not assumed pure.
Rule approvals and snapshot validation apply to these fixes like other analyzer
edits. This is bounded static detection, not a proof of general program
equivalence.

## Conservative boolean and object simplifications

`redundant-ternary` and `redundant-boolean-expression` recognize boolean
ternaries, literal negation, redundant boolean coercion, comparisons with
boolean literals, and logical identity operations. The simplifier retains
evaluation of expressions with possible effects and requires a syntactically
guaranteed boolean before removing coercion. It does not assume a TypeScript
annotation proves a value's runtime type.

`object-shorthand` recognizes matching identifiers, quoted and constant
computed string keys, and parenthesized matching values. Dynamic keys and
`__proto__` remain unchanged. `empty-spread` recognizes object spreads that
copy no enumerable own properties, including consecutive and nested empty
literal spreads. Object fixes remove only comment-free ranges and their
associated commas. Array and argument spreads with empty literals remain
review-only because modified iterators can yield values or perform other work.

## Import groups and relative paths

`import-grouping` separates consecutive built-in, package, project-alias, and
relative imports with blank lines. It handles imports on the same line and
preserves existing line ending styles. Split groups are review candidates;
an automatic fix never reorders module evaluation or moves comments.

`relative-import-consistency` reports mixed extensionful and extensionless
relative code specifiers in a file, including re-exports, dynamic literal
imports, import types, import-equals, and unshadowed CommonJS require calls.
Non-code assets and unresolved dynamic expressions are excluded. These
findings are informational: module-resolution settings can require mixed
styles, so no paths are rewritten.

## Review and replay cleanup runs

```sh
cleanser history --runs
cleanser history --verify
cleanser undo --run=RUN_ID --yes
cleanser redo --run=RUN_ID --yes
```

Replace RUN_ID with the UUID printed by history. Verification reads both snapshots and checks sizes and hashes against the local manifest. Protect the history directory like the original source. Its checksums cannot authenticate an untrusted replacement manifest.

Undo requires all current files to match the recorded formatted versions. Redo requires the original versions. Both check the current configuration, paths and bytes, then use the project lock and atomic per-file writes. If a write fails, Cleanser attempts reverse-order rollback and reports any file requiring manual review. External edits and process crashes can interrupt recovery. There is no background journal replay. For several overlapping runs, undo newest first and redo oldest first.

## Local rule packs

```sh
cleanser packs list
cleanser packs show imports
cleanser packs install imports@1.0.0
```

Installation creates a versioned configuration file exclusively and never enables it automatically. Review it, then set `cleanser.extends` to the returned filename if appropriate. If you already extend a team config, merge the desired rules into that config instead. The bundled catalogue operates offline. It has no third-party upload or remote update service.

### Hosted rule registries

A registry is a static HTTPS directory that you operate or explicitly trust.
It contains `index.json` and `packs/NAME/VERSION.json` files. Generate a
bundle with `cleanser packs publish NAME 1.0.0` from the project whose
analysis rules you want to share. Save the JSON output as
`packs/NAME/1.0.0.json`, then run `cleanser packs index packs/NAME/1.0.0.json`
and save the output as `index.json`. Pass multiple bundle files to index
to include multiple versions. Upload these files to your chosen static host
when you are ready. No command uploads files or creates a hosted service.

```sh
cleanser packs search https://registry.example.org/cleanser/index.json imports
cleanser packs remote-show https://registry.example.org/cleanser/index.json imports@1.0.0
cleanser packs remote-install https://registry.example.org/cleanser/index.json imports@1.0.0
cleanser packs update-check https://registry.example.org/cleanser/index.json imports@1.0.0
cleanser packs update https://registry.example.org/cleanser/index.json imports@1.0.0
```

Search and update-check only read the index. Remote-show downloads and
validates a pinned bundle. Update selects the highest newer numeric
major.minor.patch version and installs a new configuration file exclusively.
It leaves the old file and active configuration unchanged. Review the
downloaded rules before changing `cleanser.extends`. Re-running an install
for an existing file fails safely. Schedule update-check explicitly in your
own CI if desired. No network calls run in the background.

Registry URLs must use canonical HTTPS on a public DNS host. Redirects,
credentials, query strings, private addresses and oversized responses are
rejected. Requests use a pinned DNS result, a ten-second deadline and a
1 MiB response limit. Only declarative rule settings are accepted. Bundle
checksums detect corruption or inconsistency with the index. A registry
operator can change both, so choose a trusted registry. Publisher signatures,
central hosting and background updates are not provided.

## Find similar function bodies

Near-duplicate detection is disabled by default. Enable it in `.cleanser.clns` when reviewing a project for repeated code.

```yaml
cleanser:
  analysis:
    rules:
      near-duplicate-code: info
```

Run `cleanser analyze` to see candidates. The rule compares normalized statements in JavaScript and TypeScript function bodies. It reports at least 80% shared statements, with at least four shared statements and five statements per body. Exact duplicates remain under `duplicate-code`. Statement order is not considered by the similarity score, so review the actual code before deciding to refactor. No automatic fix is offered.

To bound work, the search indexes at most 2,000 eligible functions, considers bodies of 5–64 statements and checks at most 64 indexed candidates per function. The index also caps each statement's candidate list at 32. These limits can omit matches. Similarity does not establish semantic equivalence.

## Documentation coverage

The project audit reports Markdown document and heading counts, local link
counts, and the number of documents linked from another scanned document.
Unlinked documents include entry points such as the README. These counts
describe the scanned link structure and do not measure content quality.

Local link validation supports inline links and images, full, collapsed and
shortcut references, and unused reference definitions. Each resolved reference
use counts once; an unused definition counts once. Duplicate definitions use
the first definition, and undefined reference syntax is treated as Markdown
text. Code examples are excluded. URL paths and fragments are decoded separately;
malformed encodings, missing local targets, symlinks and targets outside the
project are reported. Heading fragments are checked against scanned Markdown
documents, including explicit HTML `id` attributes and legacy `<a name>` anchors. The audit skips remote URLs by default.

To check one public link, run `cleanser audit --check-link=https://example.org/guide` with the exact canonical URL present in the Markdown. This sends a single HTTPS HEAD request to that destination. The checker rejects credentials, query strings, fragments, custom ports, IP literals and non-public IPv4 destinations. It pins the checked DNS address, sets a five-second deadline and follows zero redirects. HTTP 404 and 410 indicate missing documents. Other failures, redirects, IPv6-only hosts and unsupported HEAD requests remain unverified. No cookies, source text or response bodies are needed. Use the option only for links you intend to contact.

## Framework and build inspection

Run `cleanser audit` for review findings with file, line and column locations, or
`cleanser audit --json` for machine-readable results. The audit identifies
likely frameworks from dependency manifests and build markers, then inspects
recognized source or configuration files within each detected project.

| Feature         | Supported static inspection                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| #223 React      | Imported hook calls inside conditional branches or loops; raw JSX HTML                                   |
| #224 Next.js    | App Router imports, client/server-only import conflicts, Pages Router data exports in App Router entries |
| #225 Vue        | Template directive conflicts, unkeyed lists, raw HTML                                                    |
| #226 Angular    | Component template conflicts, missing literal resource references, workspace directory references        |
| #227 Svelte     | Unkeyed each blocks and raw HTML tags                                                                    |
| #228 Node.js    | Bare CommonJS references in ES modules, missing literal JavaScript main/bin entries                      |
| #229 Express    | Duplicate direct literal method/path registrations, missing handler arguments                            |
| #230 NestJS     | Duplicate literal controller routes, repeated direct module entries                                      |
| #231 Django     | Literal debug and wildcard host settings, duplicate imported URL patterns                                |
| #232 Flask      | Explicit debug mode and duplicate literal route/method registrations                                     |
| #233 Laravel    | Duplicate top-level literal Route facade registrations in routes files                                   |
| #234 Spring     | Duplicate literal HTTP mappings inside annotated REST controllers                                        |
| #235 .NET       | Minimal API duplicate routes, unconditional MSBuild project references, target framework declarations    |
| #236 Cargo      | Literal manifest target/dependency paths, conventional crate-root external module paths                  |
| #237 Go modules | Module directives, literal local replacements, mixed package declarations in ordinary source files       |
| #238 CMake      | Top-level literal subdirectories and duplicate target declarations                                       |

JSON includes `summary.frameworkAnalysis.projects`, with a project root,
manifest paths, checked/skipped file counts, location-bearing evidence and
finding counts. `metadata-only` indicates a marker without corroborating
supported source/configuration evidence; `corroborated` indicates at least one
recognized source/configuration construct. These labels are not a guarantee
of framework installation or a working build. Each finding has its framework
ID, project root, confidence (`high` for direct syntax patterns or `review`
where context matters), and `reviewOnly: true`. Even high-confidence
findings are not automatic fixes.

Nested ecosystem manifests form separate boundaries, including nested packages
that do not declare the parent framework. Multiple frameworks may coexist at
one root. Detection is limited to recognized dependency/marker formats
(including Python requirements, PEP 621 arrays, Poetry and Pipfile dependency
tables). Source inspection uses bundled parsers; CMake and go.mod use narrowly
scoped literal command/directive scanning. No project scripts, compilers,
dependency installs, framework configurations as executable code, or
network requests are run by these checks.

Files are inspected only within the scanned project. Generated, vendored and
common dependency directories are excluded. Unreadable, non-UTF-8,
oversized, symlinked and unparseable inputs are skipped. Inspection is bounded
to 512 KiB per file, 24 MiB of source, 1,500 cached reads and 256 detected
projects; up to 100 findings and 100 evidence entries are retained per
project/framework pair. The JSON reports budget exhaustion and truncation.
A missing path means absent from the scanned file inventory, not necessarily
missing at build time; generated files, ignored directories, empty directories
and out-of-tree references may not be represented. Dynamic paths, conditional
CMake/MSBuild declarations, custom aliases, indirect registrations, runtime
routing, framework version differences and full type resolution are outside
the supported scope. Review findings in context; a clean audit is not a
substitute for framework linting, builds or integration tests.

## Crash recovery

Every multi-file write (`clean`, applying safe fixes, and run `undo`/`redo`) records a transaction in `.cleanser-journal/` before the first project file is touched. The journal holds each file's original and new content with SHA-256 checksums, and its manifest is renamed into place only after every snapshot is on disk. A journal directory without a manifest therefore means no project file was ever written.

A finished or fully rolled-back operation deletes its journal. After a crash, `kill -9` or power loss, the journal and `.cleanser.lock` remain, and further writes are refused until you resolve the transaction:

```sh
cleanser recover                      # show per-file state: untouched, written, diverged
cleanser recover --rollback --yes     # restore the original content of written files
cleanser recover --forward --yes      # finish the remaining writes
cleanser recover --discard --yes      # drop the journal without touching any file
```

Recovery changes a file only while its bytes still match the journal exactly. A file edited after the crash is reported as `diverged`, left untouched, and keeps the journal alive (exit code 1) until you decide; `--discard` then closes it. Leftover `.cleanser-tmp-*` files for journaled targets are removed.

Recovery clears `.cleanser.lock` only when it names a dead process on the same host. A live process, another host or an unreadable owner is left for you to resolve. Process IDs can be reused, so check that no Cleanser process is running before confirming. Journals that fail a checksum or contain paths outside the project are rejected rather than trusted. Recovery works on text snapshots and does not run any project code.

## Redundant TypeScript annotations

The `redundant-type-annotation` rule reports review candidates for initialized
variables and class properties, defaulted function parameters, and function
returns whose expressions can be independently inferred. Primitive expressions
are handled directly. For supported structural types, aliases, arrays and
tuples, the analyzer checks a temporary in-memory compilation without the
annotation and compares the inferred and declared types. It preserves
literal widening, readonly and optional distinctions.

Findings are informational. Explicit public contracts may be intentional.
Cleanser does not remove annotations automatically. Callbacks, overloads,
generic functions, complex expressions, recursive types and uncertain types
are outside the supported proof. Structural probes are bounded to eight per
file and 32 per analysis, with a 65,536-character source limit. A resource
limit finding indicates that remaining candidates were not checked.

## Full-screen terminal review

Run `cleanser clean --tui` in an interactive terminal to review each proposed
formatting change. Use the arrow keys to scroll vertically or horizontally,
Page Up and Page Down to move by a screen, and Home or End to jump vertically.
Press A to approve a file, D or N to decline, and Q or Escape to cancel the
entire operation before writes begin. Ctrl+C also cancels. The terminal must
be at least 20 columns by 6 rows. Use `cleanser clean --interactive` for
line-based review in a terminal or a scripted input stream.

The viewer displays the same verified formatting proposals as the normal
clean command. Existing file approvals, backup and transaction safeguards
remain active. The interface does not run in non-interactive terminals.

## Workspace cleanup

Run `cleanser workspace-clean` to preview eligible candidates. Use
`--format=json` for a machine-readable plan. The command never changes files
without `--apply` and explicit approval.

```sh
cleanser workspace-clean --apply --interactive
cleanser workspace-clean --apply --approve=scratch.tmp
cleanser workspace-restore --run=RUN_ID --apply
```

Repeat `--approve=PATH` for multiple exact project-relative paths. Interactive
review defaults to decline. Cleanser checks the plan again before moving
approved files into `.cleanser-workspace-backups/`. The command prints the run
ID needed to restore them. Restoration checks backup hashes and refuses to
overwrite existing files. Keep the backup directory until recovery is no
longer needed and exclude it from version control.

Candidates are limited to temporary, backup and log files and empty
directories. Git-tracked files, symbolic links, protected paths and files
larger than 16 MiB are excluded. Configured file approvals also apply.
Nonempty build directories, apparently unused source files and assets
remain review-only. Git must be available to check tracking status.

## Missing public documentation

The analyzer reports missing descriptions for exported JavaScript and
TypeScript declarations and public class, interface and type members.
Local export aliases and supported CommonJS assignments are checked at their
declaration. Re-exports are checked at the defining file, avoiding duplicate
findings. Private and protected members and local variables are excluded.

Bundled language parsers also check statically visible top-level declarations
using Python docstrings, Rust/Dart/Swift documentation comments, Go comments,
Javadoc, C# XML comments, Doxygen-style comments, PHPDoc, Kotlin KDoc,
Ruby comments and Lua triple-dash comments. Language visibility is determined
conservatively. Non-JS/TS member visibility, generated declarations and
dynamic exports are not inferred. Findings are informational by default and
respect the configured rule severity and overrides.

## Invalid JSDoc

The `invalid-jsdoc` warning checks JSDoc parser errors in JavaScript and
TypeScript, including malformed type expressions and repeated singleton tags.
For function declarations and directly initialized function variables and
properties, it also reports duplicate parameter names and names absent from
the signature. Dotted parameter names and optional parameters are supported.
Destructured signatures are checked for duplicates without guessing their
documented root names. Custom tags and repeated tags such as `@throws` are
allowed. Ordinary comments are not interpreted as JSDoc.

This is a review diagnostic with no automatic rewrite. Set
`analysis.rules.invalid-jsdoc` to `off`, `info`, `warning`, or `error` to
change its severity. JSDoc type assignability and custom tag semantics are
outside this check.

## Type checking

Run `cleanser typecheck` from the directory containing `tsconfig.json`, or
use `cleanser typecheck --format=json` for machine-readable diagnostics.
Errors produce exit code 1. Without a root configuration the command reports
that checking was skipped. TypeScript compiler options, includes and
references are read from the project configuration.

Solution-style configurations and nested project references are checked
without building or writing declarations, JavaScript or build-info files.
References must resolve to regular configuration files inside the project
root. Missing, circular and outside-root references are reported, and traversal
is limited to 256 projects. Source redirects allow referenced projects to be
checked without prebuilt declarations. This command uses the bundled
TypeScript compiler and does not run other language compilers or build scripts.

## Compiler output comparison

Run `cleanser verify --compiler` or add `--format=json` for a report.
JavaScript and TypeScript files use the bundled compiler. When a root
`tsconfig.json` exists, Cleanser also compiles the configured project and
its references twice in memory, using the original sources and proposed
formatting together. Module resolution and compiler options apply.
JavaScript and configured declaration output are compared. Source maps and
build-info files are excluded. Project errors or differing output fail
verification and appear in `summary.compilerProject`.

Additional language comparisons use the following standalone adapters.

| Language   | Required tool                                        | Comparison                                                |
| ---------- | ---------------------------------------------------- | --------------------------------------------------------- |
| Python     | Python 3.8+                                          | Code objects, bytecode, constants and exception tables    |
| C          | GCC or Clang                                         | Assembly                                                  |
| C++        | G++ or Clang++                                       | Assembly                                                  |
| Rust       | rustc                                                | LLVM IR for a Rust 2021 library                           |
| Java       | javac                                                | Class files with annotation processing disabled           |
| C#         | Roslyn csc or installed .NET SDK                     | Deterministic library assembly                            |
| Go         | Go toolchain                                         | Object file with no project imports                       |
| PHP        | PHP CLI with tokenizer (built-in or local extension) | Parser tokens, preserving all except whitespace tokens    |
| Ruby       | MRI Ruby                                             | Instruction sequence binary                               |
| Swift      | swiftc                                               | LLVM IR                                                   |
| Kotlin     | kotlinc with JDK                                     | JVM class files                                           |
| Dart       | Dart SDK                                             | Kernel file                                               |
| Lua        | luac                                                 | Stripped bytecode                                         |
| SQL        | Python with SQLite                                   | EXPLAIN instructions for a standalone read-only statement |
| Shell      | Bundled shell grammar                                | Canonical parser/printer output                           |
| PowerShell | pwsh                                                 | PowerShell parser tokens                                  |
| Svelte     | Bundled Svelte compiler                              | Client/server JavaScript and CSS                          |
| Astro      | Bundled Astro compiler                               | Component JavaScript, CSS, scripts and metadata           |

For languages without an ordinary compiler artifact, parser output is
labelled separately in `compilerOutputMethod`. This is a fallback check
with a narrower guarantee than compiled output. SQLite requires no external
database and rejects statements that need a real schema or write access.

External compiler mode invokes trusted locally installed tools with fixed
arguments, a reduced environment and a temporary working directory.
Relative and project-local PATH entries are ignored. The command does not
install toolchains, run package scripts, execute emitted programs, or
load project compiler configurations for these standalone adapters.
Temporary input and output files are removed after comparison. The project
source is unchanged. External tools are not a hardened sandbox: use trusted
compilers and avoid compiling untrusted input outside an appropriate sandbox.

Inputs are limited to 2 MiB per additional language, subprocesses to 60
seconds each and captured outputs to 16 MiB. Missing toolchains produce
`compiler-unavailable`, are counted separately, and cause a nonzero exit
code. Errors and differing artifacts also cause a nonzero exit code.
The JSON report includes `compilerOutputMethod`, `compilerOutputStatus`,
and `compilerOutputDifference` where applicable.

For C#, the .NET SDK fallback locates its installed Roslyn compiler and
matching framework reference assemblies. No MSBuild project or NuGet restore
is used. PHP starts without the user's php.ini and enables only the installed
tokenizer extension when needed. The repository CI includes a compiler
adapter job that provisions Dart and .NET and requires the nine external
language tests to run without skips.

These standalone adapters do not resolve project dependencies, link native
binaries, run build scripts or reconstruct package-specific compiler flags.
Some tools require a complete installation accessible via PATH (for example,
an installed Rust toolchain; Rustup downloads are not requested).
Raw artifact comparison can report differences from source locations,
embedded source text or compiler nondeterminism. Equal output is not a proof
of runtime equivalence. Source maps and build metadata are not compared.

## Performance budgets

The analyzer and dependency graph enforce bounded discovery, source sizes,
diagnostic counts and cooperative resource checkpoints. Override individual
limits in `cleanser.analysis.limits`; all values must be positive safe integers.

| Setting               |    Default |
| --------------------- | ---------: |
| max_files             |      10000 |
| max_file_bytes        |    4194304 |
| max_source_bytes      |  100663296 |
| max_findings          |     200000 |
| max_time_ms           |     120000 |
| max_cpu_ms            |     120000 |
| max_heap_growth_bytes |  805306368 |
| max_rss_growth_bytes  | 1073741824 |

Discovery counts supported files, even on changed-only runs; reference
resolution still requires the configured file inventory. Per-file and total
source sizes are checked before and after reads. CPU, elapsed time and memory
growth are checked between operations; CPU and RSS refer to the process, so
concurrent activity may count toward the limits. A limit failure is an error,
not a misleading successful partial scan. A streaming consumer may already
have received records before the failure and must check the exit status.

`cleanser analyze --bounded` runs a read-only built-in analysis in a separate
worker with an enforced wall-time deadline and a V8 old-generation memory
limit (16–4096 MiB, derived from the heap-growth setting). These are not an
operating-system CPU quota or an absolute native-memory sandbox. Custom
plugins are not accepted in this mode. Cancellation terminates the worker.
The normal clean transaction retains changed source snapshots for rollback
but releases unchanged file snapshots. Dependency-cycle traversal uses an
iterative strongly connected component algorithm, avoiding recursion limits.
Full TypeScript semantics still require a project compiler program.

The opt-in `--cache` keeps one bounded complete-analysis record and a separate
bounded per-file reference index, each at most 8 MiB on disk under
`.cleanser-cache`. Unchanged source digests reuse extracted references; adding
or removing files still re-resolves every reference against current paths.
Cache entries are checked for version and integrity and corruption is treated
as a miss. The in-process text cache remains metadata-validated and bounded.
The persistent records contain findings and import references, not complete
source files; treat them as private project data. Editor unsaved overrides
are not written to the persistent cache by project analysis.

Run `node bench/scale.js` for reproducible small, larger and multi-workspace
timing and RSS samples; see [extended benchmarks](extended-benchmarks.md).

### Code cleanup safety boundaries

The analyzer reports unused local bindings, compiler-proven unreachable
statements and unrooted recursive groups of top-level module functions. The
read-only project audit reports potentially unreachable modules using declared
package and script entrypoints, imports aliases and static dependency edges,
including TypeScript import types and import-equals. Public exports, framework
entrypoints and possible dynamic references limit what can be established.
Candidates require review and are never deleted automatically.

Aggressive mode can remove unused explicit TypeScript type-only imports and
individual bindings in supported multi-binding TypeScript imports. For valid
native JavaScript ESM, removing the final binding retains a bare import at the
same position so that the module still executes. Sole TypeScript runtime imports
stay review-only because compiler elision can change evaluation. The fix
rebinds the snapshot and preserves comments, export references and uncertainty
from eval or JSX. Rule approval and stale-plan checks apply. Reanalyze after
overlapping edits are declined. Invalid modules and custom source transforms
are outside this fix's scope.

Import path fixes remove redundant interior dot and parent segments in static
imports and exports, literal dynamic imports and TypeScript import types when
the source matches the on-disk file and both paths resolve to the same existing
file. Differing symlink targets, URL suffixes, escapes, repeated separators and
unresolved targets remain review-only. Custom module loaders can interpret
specifier text differently and should decline automatic fixes for this rule.
