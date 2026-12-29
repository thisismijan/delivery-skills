# Proposal: Cursor IDE Transcript Peek and Workspace or App Open Support

## Why

Cursor IDE sessions in the agent session monitor currently lack transcript turn previews in Peek, while Claude Code, Codex CLI, and Cursor CLI sessions already display recent `user`, `assistant`, and `tool` turns. In addition, `cursor-ide` sessions need their resolved `workspacePath` preserved from `state.vscdb`, `workspace.json`, and parent-to-subagent links so Open launches the right Cursor workspace, while workspace-less `cursor-ide` sessions (such as `task-*` subagents) need to focus the Cursor IDE app directly rather than fail or fall back to an unrelated repository root. Finally, when the monitor server restarts and invalidates the CSRF token, stale dashboard tabs receive HTTP 403 on Open and other POST actions and need a plain-text instruction telling the user to reload the page.

## What Changes

- Preserve validated local `workspacePath` on `cursor-ide` sessions in `factory/scripts/cursor-ide-provider.ts` from `state.vscdb` (`trackedGitRepos`, `workspaceIdentifier`, `workspaceUris`), non-symlink `workspace.json` (`folder`/`workspace`), and parent-to-subagent propagation (`subagentComposerIds` and `parentComposerId`/`subagentInfo`), while preserving zero-write read-only SQLite access and rejecting symlinks, non-local URIs, relative paths, and dash-prefixed paths.
- Keep `openSessionTarget` in `factory/scripts/monitor-peek.ts` bound to `cursor-workspace` (`["cursor", workspacePath]`) when a valid local `workspacePath` is present, and target `"cursor-app"` (`["open", "-a", "Cursor"]` on darwin, `["cursor"]` elsewhere) to focus Cursor IDE when a `cursor-ide` session has no workspace instead of falling back to `repoRoot`.
- Extend `readSessionPeek` in `factory/scripts/monitor-peek.ts` for `cursor-ide` sessions to validate the composer ID against path traversal, locate transcripts under `<cursorHome>/projects/*/agent-transcripts/` (supporting `<composerId>.jsonl`, `<composerId>/<composerId>.jsonl`, `<composerId>/transcript.jsonl`, and `<parent>/subagents/<composerId>.jsonl`) with strict symlink rejection and realpath confinement inside `<cursorHome>`, read bounded tails (`<= 256 KB`), and emit up to the last 5 sanitized `user`, `assistant`, and `tool` events.
- Update `postJson` in `factory/scripts/monitor-ui.ts` so HTTP 403 responses from Open and other POST actions surface a plain-text error instructing the user to reload the page to refresh the CSRF token.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Add Cursor IDE transcript Peek with symlink/realpath confinement and bounded tail reads, `cursor-ide` workspace-or-app Open targeting, `workspacePath` extraction on `cursor-ide` sessions, and HTTP 403 CSRF reload guidance in `postJson`.

## Impact

- Updates `factory/scripts/cursor-ide-provider.ts`, `factory/scripts/cursor-ide-provider.test.ts`, `factory/scripts/monitor-peek.ts`, `factory/scripts/monitor-peek.test.ts`, `factory/scripts/monitor-ui.ts`, `factory/scripts/monitor-ui.test.ts`, and `factory/scripts/monitor-server.test.ts`.
- Keeps `factory/scripts/monitor-ui.ts` edits strictly confined to `postJson` to avoid conflicts with parallel Batch 2 MRs.
- Preserves zero-write read-only SQLite access for `cursor-ide` and existing non-killable capabilities.

## Out of Scope

- Stop or kill actions for `cursor-ide` sessions (which remain strictly read-only).
- Follow-up prompt submission into Cursor IDE chats.
- Full transcript search, pagination beyond the last 5 events, or raw JSONL download.
