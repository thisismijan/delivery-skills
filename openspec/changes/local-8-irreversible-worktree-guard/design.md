# Design: Expand irreversible worktree guard and worker edit locks

## Context

`factory/scripts/commit-guard.ts` tokenizes shell commands into simple commands of unquoted words (`shellCommands`), inspects `git`, `gh`, and `glab` invocations (`inspectWords` / `inspectShell`), and evaluates both shell and non-shell tool payloads (`commandFromPayload` / `evaluatePayload`) across Claude Code, Cursor, and Codex hook protocols.

Two gaps remain:
1. Destructive local worktree commands (`git clean -f`, `git stash drop`, `git stash clear`, `git checkout -- <path>`, `git restore <path>`) are not refused by `inspectWords`, so an agent can discard uncommitted changes irreversibly.
2. File-edit tool calls (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `StrReplace`, `apply_patch`) are not structurally inspected in `commit-guard.ts` and are not matched by Claude/Codex `PreToolUse` hook matchers, so an autonomous worker running with `DELIVERY_WORKER_JOURNAL` set could modify hook/harness files, host settings, or locked test files mid-run. Furthermore, without structural handling for file-edit tools, `commandFromPayload` treats the JSON-encoded file contents as shell text and can false-positive on documentation or test fixtures that mention forbidden shell commands.

## Goals / Non-Goals

**Goals:**
- Refuse `git clean -f/--force`, `git stash drop/clear`, `git checkout -- <path>` (and `git checkout .`), and working-tree `git restore` across all sessions and host protocols, including command chains, wrappers (`env`, `git -C`, `bash -c`), quoted flags, and aliases.
- Preserve all safe git commands: `git clean -n/--dry-run`, `git stash` (`list`/`show`/`push`/`pop`/`apply`), `git checkout <branch>` / `git checkout -b <branch>`, and `git restore --staged <file>` / `git restore -S <file>`.
- Enforce worker-scoped edit locks when `DELIVERY_WORKER_JOURNAL` is set and non-empty, blocking edits to harness/hook/host-settings paths and declared locked test paths (`DELIVERY_LOCKED_TEST_PATHS` and `.delivery/locked-tests.json`), while allowing normal source edits in workers and leaving interactive sessions unaffected.
- Register file-edit `PreToolUse` matchers in Claude and Codex adapter templates and settings installers so host runtimes actually invoke `commit-guard.ts` before file edits.

**Non-Goals:**
- Adding Stop verification hooks, changing `bar-guard.ts`, or adding new `doctor.ts` hygiene checks.
- Blocking interactive file edits when `DELIVERY_WORKER_JOURNAL` is unset.

## Decisions

### Decision 1: Parse destructive local git subcommands structurally inside `inspectWords`

Each destructive subcommand gets a linear-time argument inspector operating on `words` starting at `rest = sub + 1` and stopping option parsing at `--`:
- **`git clean`**: Scans options before `--` (tracking `-e`/`--exclude` values). Refuses when `-f` (including clusters like `-fd`, `-fx`, `-fdx`, `-df` via `setsShortFlag(word, "f", "e")`) or `--force` (or unambiguous prefix `--forc`) is present. Also refuses `git -c clean.requireForce=false clean ...` unless `-n` / `--dry-run` is present. Dry-run invocations (`git clean -n`, `git clean --dry-run`, `git clean -nd`) stay allowed.
- **`git stash`**: Finds the first non-option positional argument before `--` (skipping options that precede a subcommand). Refuses `drop` and `clear`; refuses an unexpanded variable/substitution as the stash action word. Leaves `stash`, `list`, `show`, `push`, `save`, `pop`, `apply`, and `branch` allowed, even when `-m "..."` contains the word `drop` or `clear`.
- **`git checkout`**: Scans arguments while respecting option values (`-b`, `-B`, `--orphan`, `--conflict`, `-U`, `--unified`, `--pathspec-from-file`). Refuses when standalone `--` appears (file discard via `git checkout [ref] -- <path>`) or standalone `.` appears as a positional pathspec (`git checkout .`). Branch switching (`git checkout main`, `git checkout -b feat/x`, `git checkout -`) stays allowed.
- **`git restore`**: Scans options before `--` (respecting `-s`/`--source`, `--conflict`, `--pathspec-from-file`, `-U`/`--unified`, `--inter-hunk-context`). Allows `-h`/`--help`, or unstage-only calls where `--staged`/`-S` is set (and not negated by `--no-staged`) while neither `--worktree`/`-W` nor `-s`/`--source` is set. All other `git restore` calls are refused.
- **`alias.*` guard**: Extends `ALIAS_HIDES_REFUSAL` to include `clean|stash|checkout|restore` so inline git aliases cannot bypass the new refusals.

### Decision 2: Decide file-edit tools structurally, gated on `DELIVERY_WORKER_JOURNAL`

Just like `nativePullRequestDecision`, `workerEditLockDecision(toolName, toolInput, options)` recognizes file-edit tools (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `EditNotebook`, `StrReplace`, `apply_patch`, `edit_file`, `write_file`, `create_file`, `replace_in_file`, `delete_file`, `Delete`) after stripping any `mcp__<server>__` prefix and normalizing to lowercase alphanumeric.

- When `toolName` is not a file-edit tool, it returns `undefined` so all shell, MCP, and native PR paths remain unchanged.
- When `toolName` is a file-edit tool and `DELIVERY_WORKER_JOURNAL` is unset or blank, it returns `{ blocked: false }` immediately. Returning a structural allow verdict also avoids running shell text patterns over edited file contents (for example, editing test fixtures or documentation that quote refused commands).
- When `DELIVERY_WORKER_JOURNAL` is set and non-empty:
  1. Extract target path(s) from `tool_input` (`file_path`, `notebook_path`, `path`, `target_file`, `target_notebook`, `file`, `filepath`, `filename`, `new_path`, `destination`, `dest`, nested `edits`/`files` arrays, or `apply_patch` patch headers `*** Update File:`, `*** Add File:`, `*** Delete File:`, `*** Move to:`, unified diff `+++`/`---`/`diff --git`).
  2. Fail closed if the payload is malformed, contains NUL bytes, or yields no target path, or if locked-test configuration (`DELIVERY_LOCKED_TEST_PATHS` JSON array or `.delivery/locked-tests.json`) is malformed.
  3. Normalize every path (convert backslashes, resolve relative paths against `cwd`, collapse `..`/`.`, and also inspect `realpathSync` when resolvable on disk) so traversal (`src/../.claude/settings.json`) and symlinks cannot bypass checks.
  4. Refuse if any path matches a protected harness/hook/settings pattern (`.claude/settings*.json`, `.cursor/hooks.json`, `.codex/hooks.json`, `hooks.json`, `.claude/hooks/*`, `.cursor/hooks/*`, `.codex/hooks/*`, `adapters/*/settings.json`, `commit-guard.ts`, `bar-guard.ts`, `_factory/scripts/*`, `<FACTORY_ROOT>/scripts/*`, `.git/hooks/*`) or any declared locked test path from `DELIVERY_LOCKED_TEST_PATHS` or `.delivery/locked-tests.json`.
  5. Allow all other file edits.

### Decision 3: Register file-edit `PreToolUse` matchers on Claude and Codex adapters

- Claude Code & Claude Desktop (`claude-settings.ts`, `adapters/claude-code/settings.json`, `adapters/claude-desktop/settings.json`): add `"Edit|Write|MultiEdit|NotebookEdit"` to `GUARDED_MATCHERS`.
- Codex (`codex-settings.ts`, `adapters/codex/hooks.json`): add `"Edit|Write|apply_patch"` to `GUARDED_MATCHERS`.
- Cursor (`cursor-settings.ts`, `adapters/cursor/hooks.json`): already hooks `preToolUse` with `failClosed: true`, covering all native edit tools.

## Test seams

- **Seam A, unit tests in `factory/scripts/worktree-guard.test.ts`**: Direct tests for `decideCommand`, `evaluateCommand`, `evaluatePayload`, and `workerEditLockDecision` covering every refused and allowed git command variant, chained/wrapped commands, worker edit locks (harness files, host settings, locked test env/file formats, path traversal, symlinks, `apply_patch`), normal worker edits, interactive edits, and fail-closed malformed payloads.
- **Seam B, cross-protocol subprocess tests in `factory/scripts/worktree-guard.test.ts`**: Spawns `bun commit-guard.ts` with Claude, Cursor, and Codex protocols and real environment variables (`DELIVERY_WORKER_JOURNAL`, `DELIVERY_LOCKED_TEST_PATHS`) to verify stdin/stdout framing.
- **Seam C, adapter and installer tests**: `claude-settings.test.ts`, `codex-settings.test.ts`, `cursor-settings.test.ts`, `doctor.test.ts`, `claude-desktop-adapter.test.ts`, `install-hosts.test.ts`, and `workflow-contracts.test.ts`.
