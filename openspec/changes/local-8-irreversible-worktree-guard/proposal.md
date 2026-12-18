# Proposal: Expand irreversible worktree guard and worker edit locks

## Why

The mutation guard already refuses force pushes, hard resets, AI attribution, and human-owned forge or tracker mutations. An agent can still irreversibly wipe uncommitted local work with `git clean -f`, `git stash drop`, `git stash clear`, `git checkout -- <path>`, or `git restore <path>`. During an autonomous worker run (`DELIVERY_WORKER_JOURNAL` set), a worker can also attempt to modify its own harness scripts, host settings, hook configurations, or declared locked test files mid-run.

## What Changes

- Extend `factory/scripts/commit-guard.ts` (`inspectShell` / `decideCommand`) so every session across every supported host protocol refuses irreversible local worktree-wiping commands:
  - `git clean` with `-f` / `--force` (including combined short flags such as `-fd`, `-fx`, `-fdx`, `-df` and `-c clean.requireForce=false` without dry-run), while keeping dry-run `git clean -n` / `--dry-run` allowed.
  - `git stash drop` and `git stash clear`, while keeping `git stash`, `git stash list`, `git stash show`, `git stash push`, `git stash pop`, and `git stash apply` allowed.
  - `git checkout -- <path>` (and `git checkout .`), while keeping branch switches such as `git checkout <branch>` and `git checkout -b <branch>` allowed.
  - `git restore <path>` (working-tree discard, including `--worktree`, `-W`, `-SW`, and `--source=...`), while keeping `git restore --staged <file>` / `git restore -S <file>` (unstage-only) allowed.
- Extend `factory/scripts/commit-guard.ts` with worker-scoped edit locks active only when `DELIVERY_WORKER_JOURNAL` is set and non-empty:
  - Inspect file-edit tool calls across host protocols (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `StrReplace`, `apply_patch`, and related file-edit tool names), extract target path(s) from structured inputs or patch headers, normalize paths against traversal (`..`) and symlinks, and fail closed when a worker file-edit payload carries no inspectable path.
  - Refuse edits to harness/hook files and host settings paths (`.claude/settings*.json`, `.cursor/hooks.json`, `.codex/hooks.json`, `hooks.json`, `adapters/*/settings.json`, `commit-guard.ts`, `bar-guard.ts`, `_factory/scripts/`, `<FACTORY_ROOT>/scripts/`, `.git/hooks/`).
  - Refuse edits to declared locked test paths from `DELIVERY_LOCKED_TEST_PATHS` (colon-, newline-, or JSON-array-delimited relative/absolute paths or glob prefixes) and/or `.delivery/locked-tests.json` when present in the repository.
  - Keep normal source edits in worker sessions allowed and interactive non-worker sessions completely unaffected for file edits.
- Wire file-edit `PreToolUse` matchers into `factory/scripts/claude-settings.ts`, `factory/scripts/codex-settings.ts`, `adapters/claude-code/settings.json`, `adapters/claude-desktop/settings.json`, and `adapters/codex/hooks.json` (Cursor already routes all tool calls through `preToolUse` with `failClosed: true`).

## Capabilities

### Modified Capabilities

- `mutation-boundary`: globally refuse irreversible local worktree-wiping git commands across all protocols, and enforce worker-scoped edit locks on harness files, host settings, and declared locked test paths when `DELIVERY_WORKER_JOURNAL` is active.

## Impact

- Updates `factory/scripts/commit-guard.ts`, `factory/scripts/claude-settings.ts`, `factory/scripts/codex-settings.ts`, `adapters/claude-code/settings.json`, `adapters/claude-desktop/settings.json`, and `adapters/codex/hooks.json`.
- Adds unit and cross-protocol hook tests in `factory/scripts/worktree-guard.test.ts`, and updates hook-matcher assertions in `factory/scripts/claude-settings.test.ts`, `factory/scripts/codex-settings.test.ts`, `factory/scripts/doctor.test.ts`, and `factory/scripts/workflow-contracts.test.ts`.
- Out of scope: Stop verification hooks, doctor hygiene checks, post-hoc bar-guard changes, and blocking non-destructive git reads or branch switches.
