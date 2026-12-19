# File approvals and automatic formatting

Start Cleanser in the project directory and keep the terminal running:

```sh
cleanser init
cleanser watch
```

If a configuration already exists, skip the init command. Edit `.cleanser.clns`:

```yaml
cleanser:
  version: 1
  trigger: onSave
  approvals:
    index.html: APPROVE
    style.css: DECLINE
    src/script.js: APPROVE
```

Merge this example into existing settings. In approval mode, Cleanser watches saved
changes and uses the existing formatter and safety checks. It does not rewrite
source files when the watcher starts.

| Decision             | Automatic formatting                        |
| -------------------- | ------------------------------------------- |
| APPROVE              | Format an eligible file after a disk change |
| DECLINE              | Skip the file                               |
| Unlisted (UNDECIDED) | Skip the file                               |

The presence of the approvals mapping enables this policy; an empty mapping skips
all automatic formatting. A configuration without the mapping keeps the previous
watch and extension behavior. File paths are exact project-relative paths, with
forward slashes recommended. Duplicate normalized paths, traversal, absolute
paths and unknown decisions are rejected. On Windows, matching is case-insensitive
and paths are normalized to lowercase; on other platforms case is preserved.
A POSIX filename that cannot be represented by a portable key remains undecided.
Existing includes, excludes, supported
formats, protected paths and safety settings still apply. An approval does not
authorize analyzer fixes or refactoring. Inherited approval mappings are merged
by path; the child overrides its parent's decision for the same path.

## Terminal control

In another terminal in the same project:

```sh
cleanser status
cleanser approve style.css
cleanser decline index.html
cleanser approve src/script.js --format
```

Approving or declining changes the persisted configuration while retaining
unrelated YAML settings and comments. JSON configurations are supported too.
The first approval command enables approval mode. Plain approve does not format
immediately; save the file again, or use approve with --format for immediate
safe formatting of that file. If safety checks prevent the immediate format, the
command exits unsuccessfully but the approval remains saved. Status lists
included files and flags entries for
missing or excluded files. A rename does not transfer the previous approval.
If a concurrent Cleanser operation holds the project lock, retry the command
when the operation finishes.

The watcher polls at one-second intervals by default, coalescing changes between
polls. It reloads inherited and local configuration, pauses writes for invalid
missing or conflicting configuration, resumes pending eligible saves after
configuration recovery, and ignores its own formatted output. It retries a
pending save when another Cleanser operation releases the project lock. It can also
run with `cleanser watch --check` for read-only checks.

## Editor behavior and safety

When approval mode is active, the terminal watcher is the automatic
disk-formatting owner. The Cleanser VS Code extension displays the file's
decision and disables its separate on-save write routine to avoid competing
with the watcher. Cleanser range formatting and LSP formatting requests respect
the approval policy. Explicit manual CLI cleanup and the extension's manual
format command retain their existing behavior, so their use is an independent
authorization to format. Other editor formatters are outside Cleanser's control.

The watcher skips a file whose formatted output fails source-equivalence
verification and continues with other eligible files. In HTML, text-node
whitespace remains significant to that check, so some otherwise valid
formatting changes are deliberately skipped.

The watcher operates on saved files, not unsaved editor buffers. Existing backups
and atomic replacement are used. Approval, configuration, path and content are
rechecked before replacement. Cleanser cannot lock external editors or guarantee
atomic compare-and-swap with every filesystem: an external save could occur
between the last verification and the filesystem rename. Keep version control
enabled and review changes. Stop the watcher with Ctrl+C.
