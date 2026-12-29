# mutation-boundary

## Purpose

Denies human-owned mutating commands and equivalent API calls, and exposes the same decision to host adapters.

## Requirements

### Requirement: Human-owned commands are denied
The guard SHALL deny merge, close, Jira mutation, force-push, hard reset, and equivalent `glab`, `gh` or `curl` API calls, and SHALL allow read-only calls.

#### Scenario: Merge or close is denied
- **WHEN** a command merges or closes a merge request through the CLI or through an API call
- **THEN** the decision is blocked with a reason naming the human-owned action

#### Scenario: Jira mutation is denied
- **WHEN** a command or tool name creates, edits or transitions a Jira issue through the tool or the REST API
- **THEN** the decision is blocked

#### Scenario: Force-push and hard reset are denied
- **WHEN** a push uses a force flag or a plus-prefixed refspec, or a command runs a hard reset
- **THEN** the decision is blocked

#### Scenario: Reads stay allowed
- **WHEN** a command only reads merge requests or Jira issues with a GET
- **THEN** the decision is not blocked

### Requirement: The hook adapter fails closed
The Claude Code hook SHALL return a deny decision for any payload it cannot interpret, including a payload with no command.

#### Scenario: Forbidden command payload
- **WHEN** the hook receives a payload whose command is forbidden
- **THEN** it prints a deny decision with the reason

#### Scenario: Malformed payload
- **WHEN** the payload is not valid JSON or has no command
- **THEN** the hook prints a deny decision

### Requirement: Irreversible local worktree-wiping git commands are denied globally
The guard SHALL deny `git clean` with `-f` or `--force` (including combined short flags and `clean.requireForce=false` overrides), `git stash drop`, `git stash clear`, `git checkout -- <path>` (and `git checkout .`), and working-tree `git restore` across all sessions and host protocols (Claude, Cursor, and Codex), including when wrapped or chained in shell commands. Non-destructive variants (`git clean -n` / `--dry-run`, `git stash` list/show/push/pop/apply, `git checkout <branch>` / `-b <branch>`, and `git restore --staged` / `-S` without `--worktree`/`-W` or `--source`/`-s`) SHALL remain allowed.

#### Scenario: Forced git clean is denied while dry-run stays allowed
- **WHEN** a command runs `git clean -f`, `git clean --force`, `git clean -fd`, `git clean -fdx`, `git clean -df`, or `git -c clean.requireForce=false clean -d`
- **THEN** the decision is blocked with a clear reason across Claude, Cursor, and Codex protocols
- **AND** `git clean -n` and `git clean --dry-run` remain allowed

#### Scenario: Destructive git stash actions are denied while non-destructive stash operations stay allowed
- **WHEN** a command runs `git stash drop` or `git stash clear`
- **THEN** the decision is blocked with a clear reason across Claude, Cursor, and Codex protocols
- **AND** `git stash list`, `git stash show`, `git stash push`, `git stash pop`, and `git stash apply` remain allowed

#### Scenario: File discard via git checkout is denied while branch checkout stays allowed
- **WHEN** a command runs `git checkout -- <path>`, `git checkout HEAD -- <path>`, or `git checkout .`
- **THEN** the decision is blocked with a clear reason across Claude, Cursor, and Codex protocols
- **AND** `git checkout <branch>` and `git checkout -b <branch>` remain allowed

#### Scenario: Working-tree git restore is denied while staged-only restore stays allowed
- **WHEN** a command runs `git restore <path>`, `git restore --worktree <path>`, `git restore -W <path>`, `git restore -SW <path>`, or `git restore --source=... <path>`
- **THEN** the decision is blocked with a clear reason across Claude, Cursor, and Codex protocols
- **AND** `git restore --staged <path>` and `git restore -S <path>` remain allowed

#### Scenario: Chained and wrapped irreversible git commands are denied
- **WHEN** a refused git command appears inside a shell chain (`&&`, `;`, `|`), behind `git -C ...` or `env ...`, or inside `bash -c "..."`
- **THEN** the decision is blocked

### Requirement: Autonomous worker sessions enforce edit locks on harness, host-settings, and locked test paths
When `DELIVERY_WORKER_JOURNAL` is set and non-empty, the guard SHALL inspect file-edit tool invocations across host protocols (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `StrReplace`, `apply_patch`, and equivalent file-edit tools), normalize target paths against traversal, and deny edits to harness/hook files, host settings paths, and declared locked test paths (`DELIVERY_LOCKED_TEST_PATHS` and/or `.delivery/locked-tests.json`). Normal source edits in worker sessions SHALL remain allowed, and interactive sessions without `DELIVERY_WORKER_JOURNAL` SHALL remain unaffected for file edits.

#### Scenario: Worker edit to harness, hook, or host-settings paths is denied
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is set to a non-empty path
- **WHEN** a file-edit tool targets `.claude/settings.json`, `.claude/settings.local.json`, `.cursor/hooks.json`, `.codex/hooks.json`, `hooks.json`, `commit-guard.ts`, `bar-guard.ts`, `_factory/scripts/...`, or `.git/hooks/...` (directly or via `../` traversal)
- **THEN** the guard denies the edit before execution across Claude, Cursor, and Codex protocols

#### Scenario: Worker edit to declared locked test paths is denied
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is set and locked test paths are declared via `DELIVERY_LOCKED_TEST_PATHS` (colon-, newline-, or JSON-array-delimited paths/globs) and/or `.delivery/locked-tests.json`
- **WHEN** a file-edit tool targets any declared locked test path
- **THEN** the guard denies the edit before execution

#### Scenario: Normal worker source edits stay allowed
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is set
- **WHEN** a file-edit tool edits a normal repository source file outside protected harness/settings and locked test paths
- **THEN** the guard allows the edit

#### Scenario: Interactive sessions remain unaffected for file edits
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is unset or empty
- **WHEN** a file-edit tool edits repository files including hook files, settings, or test paths
- **THEN** the guard allows the edit

#### Scenario: Malformed worker file-edit payload fails closed
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is set
- **WHEN** a file-edit tool payload is malformed or provides no inspectable target file path
- **THEN** the guard denies the call
