# Spec Delta

## Purpose

Add Cursor IDE transcript peeking with strict path and symlink confinement, workspace-or-app Open targeting for Cursor IDE sessions and workspace-less subagents, `workspacePath` preservation in `cursor-ide-provider.ts`, and plain-text HTTP 403 CSRF reload guidance in `monitor-ui.ts`.

## ADDED Requirements

### Requirement: Cursor IDE transcript Peek with bounded tail reads and symlink confinement
`readSessionPeek` SHALL support `cursor-ide` sessions by validating the composer ID extracted from `cursor-ide:<composerId>` against path traversal, locating matching JSONL transcripts under `<cursorHome>/projects/*/agent-transcripts/` (`<composerId>.jsonl`, `<composerId>/<composerId>.jsonl`, `<composerId>/transcript.jsonl`, or `<parent>/subagents/<composerId>.jsonl`), reading a bounded tail (`<= 256 KB`), and returning up to the last 5 sanitized `user`, `assistant`, and `tool` events while refusing any symlinked directory, symlinked file, or path resolving outside `<cursorHome>`.

#### Scenario: Cursor IDE transcript returns up to the last 5 user, assistant, and tool events
- **GIVEN** a `cursor-ide` session whose `<composerId>.jsonl` transcript (flat or `<composerId>/<composerId>.jsonl`) exists under `<cursorHome>/projects/*/agent-transcripts/` with more than 5 turns across `user`, `assistant`, and `tool` events
- **WHEN** `readSessionPeek` runs with `cursorHome`
- **THEN** it reads a bounded tail and returns at most the last 5 sanitized `user`, `assistant`, and `tool` events in chronological order

#### Scenario: Symlinks and path-traversal composer IDs are refused outside cursorHome
- **GIVEN** a `cursor-ide` session with a path-traversal composer ID (such as `../secret` or `a/b`) or a transcript reachable only through a symlinked project directory, symlinked `agent-transcripts` directory, or symlinked `.jsonl` file pointing outside `<cursorHome>`
- **WHEN** `readSessionPeek` runs
- **THEN** no content from outside `<cursorHome>` is read or returned, and `readSessionPeek` degrades cleanly to the session's fallback activity without throwing

### Requirement: Cursor IDE workspacePath preservation and workspace-or-app Open targeting
`createCursorIdeProvider` SHALL preserve validated local `workspacePath` values from `state.vscdb` (`trackedGitRepos`, `workspaceIdentifier`, `workspaceUris`), non-symlink `workspace.json`, and parent-to-subagent links while maintaining zero-write read-only SQLite access. `openSessionTarget` SHALL open `cursor-workspace` at `workspacePath` when a valid local workspace directory is present, and SHALL focus `cursor-app` (`open -a Cursor` on macOS, `cursor` on Linux) when a `cursor-ide` session such as a `task-*` subagent has no workspace, without falling back to `repoRoot`.

#### Scenario: Cursor IDE workspace session opens cursor-workspace and workspace-less subagent focuses cursor-app
- **GIVEN** a `cursor-ide` session with a valid local `workspacePath` and a `cursor-ide:task-*` subagent session with no `workspacePath`
- **WHEN** `openSessionTarget` runs for each session with an unrelated `repoRoot`
- **THEN** the workspace session opens `cursor-workspace` targeting its `workspacePath`, and the workspace-less subagent focuses `cursor-app` targeting `Cursor` without ever passing `repoRoot`

#### Scenario: Cursor IDE provider preserves workspacePath from storage and parent links without writing to disk
- **GIVEN** `state.vscdb` composer entries with `trackedGitRepos`, `workspaceIdentifier`, `workspaceUris`, a non-symlink `workspace.json`, a symlinked `workspace.json`, and child subagents linked via `subagentComposerIds` or `subagentInfo.parentComposerId`
- **WHEN** `createCursorIdeProvider` lists sessions
- **THEN** valid local `workspacePath` values are attached to parents and propagated to subagents, invalid or symlinked sources are rejected, and zero bytes are written to Cursor's storage directory

### Requirement: Plain-text HTTP 403 CSRF reload guidance on dashboard POST actions
`postJson` in `monitor-ui.ts` SHALL display a plain-text error message instructing the user to reload the page whenever Open or any other POST write action receives HTTP 403 (such as after a monitor server restart invalidates the CSRF token), without using HTML-injecting DOM APIs.

#### Scenario: Stale dashboard tab receives HTTP 403 on Open or another POST action
- **GIVEN** an open monitor dashboard tab whose CSRF token no longer matches a restarted server
- **WHEN** the user triggers Open or another POST action and the server returns HTTP 403
- **THEN** the UI renders a plain-text error message in the banner instructing the user to reload the page, and never uses `innerHTML` or other HTML-injecting APIs
