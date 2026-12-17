# Spec Delta

## Purpose

Add the local Cursor CLI session provider (`cursor-cli`) to the agent session monitor so operators can inspect live local `agent` and `cursor-agent` sessions, view read-only `.delivery/` linkage, and stop local process trees through `SessionProvider.stopSession`. `LOCAL-6` owns `SessionProvider.stopSession` for Cursor CLI process-tree termination; `LOCAL-2` owns the HTTP stop routes and UI `Kill` and `Kill All` controls.

## ADDED Requirements

### Requirement: Local Cursor CLI session discovery and read-only store inspection
The monitor SHALL include a `cursor-cli` `SessionProvider` in `defaultProviders()` that detects live local `agent` and `cursor-agent` session processes, excludes utility subcommands, reads `~/.cursor/chats/` SQLite `store.db` and `~/.cursor/projects/` transcripts strictly read-only with bounded caching, reports duration, task, activity, tokens or `Unavailable`, and links `.delivery/` metadata without mutating files.

#### Scenario: Live Cursor CLI session with store.db and transcript renders normalized metrics
- **GIVEN** a live local `agent` or `cursor-agent` session process with matching read-only `store.db` or transcript data under `~/.cursor/`
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** it returns `provider: "cursor-cli"`, `runtime: "local"`, elapsed duration, assigned task, live activity, and recorded token usage (or `Unavailable` with a reason when absent), without modifying any file under `~/.cursor/`

#### Scenario: Utility subcommands and unrelated agent binaries are excluded
- **GIVEN** running processes for `agent login`, `cursor-agent status`, `agent mcp`, `agent about`, `agent --version`, `agent --help`, and `ssh-agent`
- **WHEN** the `cursor-cli` provider classifies running processes
- **THEN** none of those processes are reported as live Cursor CLI sessions

#### Scenario: Whole-token ID matching and newest-first cwd fallback prevent session misattribution
- **GIVEN** live Cursor CLI processes where one passes a chat ID on the command line, two concurrent processes share a working directory, and an older stale store predates a new process start time by more than 2 seconds
- **WHEN** the `cursor-cli` provider matches processes to local stores
- **THEN** the explicit ID matches by whole token first, concurrent same-cwd processes claim distinct stores deterministically newest-first, and no new process claims a stale store older than `startedAtMs - 2000`

#### Scenario: Read-only delivery linkage enriches matching sessions without mutating delivery state
- **GIVEN** a live local Cursor CLI session running in a worktree or command referencing a worker key in `.delivery/workers/<run-id>/dispatch.json` with a run ledger and spend file
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** the session includes `delivery` metadata (`runId`, `key`, optional `mr`, `sandboxed: false`, optional `runTokens`) and no file under `.delivery/` is created, modified, or deleted

#### Scenario: Corrupt stores and malformed transcripts degrade safely with sanitized warnings
- **GIVEN** a live Cursor CLI session alongside a corrupt SQLite `store.db` or malformed JSONL transcript file
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** the provider does not throw, still lists live sessions with honest `Unavailable` tokens, and reports a sanitized single-line warning

#### Scenario: Bounded metadata cache avoids re-reading unchanged files across polls
- **GIVEN** unchanged `store.db` and transcript files across repeated 3-second refreshes
- **WHEN** the `cursor-cli` provider refreshes twice without file changes and then after a file update
- **THEN** unchanged files are served from the bounded `(path, mtimeMs, size)` cache on the second poll and re-parsed only after their mtime or size changes

#### Scenario: Missing installation or idle host reports absent or empty cleanly
- **GIVEN** no local Cursor CLI binary, `~/.cursor/chats`, `~/.cursor/projects`, or live Cursor CLI process exists, or Cursor CLI is installed with zero live processes
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** it reports `mode: "absent"` when uninstalled or `mode: "available"` with an empty session list when installed with no active sessions, without throwing or creating files

### Requirement: Safe local Cursor CLI process-tree termination
The `cursor-cli` provider SHALL implement `SessionProvider.stopSession(id)` (consumed by `LOCAL-2` HTTP stop routes and UI `Kill` and `Kill All` controls) to stop a verified active Cursor CLI session's process tree via `SIGTERM`, bounded wait, and `SIGKILL` escalation while refusing unsafe IDs, invalid PIDs, self-PIDs, ancestors of the monitor, and shared monitor process groups without signalling.

#### Scenario: Stopping an active Cursor CLI session terminates its process tree
- **GIVEN** an active local Cursor CLI session process that has spawned a background child process
- **WHEN** `stopSession` or `defaultKillProcessTree` stops the session PID
- **THEN** both the parent process and its descendant child process terminate and the call returns a structured `{ ok: true, message }` result

#### Scenario: Unsafe IDs, invalid PIDs, self-PID, and monitor ancestors are refused without signalling
- **GIVEN** a stop request with a path-traversal ID, foreign prefix, `pid <= 1`, `pid === process.pid`, an ancestor of `process.pid`, or a process sharing the monitor's `pgid === pid`
- **WHEN** `stopSession` or `defaultKillProcessTree` validates the target
- **THEN** it refuses immediately with `{ ok: false, message }` without sending any signal, and `listSessions` marks `pid === process.pid` with `canKill: false`
