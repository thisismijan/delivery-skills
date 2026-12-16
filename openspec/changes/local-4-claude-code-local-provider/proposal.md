# Proposal: Claude Code local session provider

## Why

Operators run Claude Code on their own machines beside other agents, but the monitor cannot show those sessions. Operators cannot inspect their duration, tokens, task, or activity, nor stop them, from one place.

## What Changes

- Add a `claude-code` session provider that reads live local sessions from `~/.claude/sessions/*.json`, checks PID liveness, and parses project transcripts (and subagent transcripts) for assigned task, live activity, and deduplicated token usage.
- Hide stale session files whose PID is dead from active sessions.
- Link a session to `.delivery/` worker data read-only when its working directory matches a delivery worktree.
- Add `stopSession` that stops the session's local process tree (SIGTERM, bounded wait, SIGKILL), with an injectable killer for tests.
- Register the provider in the monitor server's default providers.

## Capabilities

### New Capabilities

- `agent-session-monitor`: Claude Code local session listing and stop control.

### Modified Capabilities

- None.

## Impact

- Adds `factory/scripts/claude-code-provider.ts` and its test, and edits `factory/scripts/monitor-server.ts` to register the provider.
- No new dependencies. Reads `~/.claude` and `.delivery/` read-only; never mutates either.
