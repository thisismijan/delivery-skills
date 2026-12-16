# Proposal: Local Cursor CLI session provider

## Why

Operators run local Cursor CLI sessions (`agent` and `cursor-agent`) alongside `.delivery/` workers and other agents, but the monitor currently shows only `.delivery/` workers. Adding a local Cursor CLI `SessionProvider` lets operators inspect running duration, assigned task, live activity, token usage (or `Unavailable`), and `.delivery/` linkage for live Cursor CLI processes, and stop them safely through the provider contract.

## What Changes

- Add `factory/scripts/cursor-cli-provider.ts` implementing `createCursorCliProvider` (`id: "cursor-cli"`, `runtime: "local"`).
- Discover live local `agent` and `cursor-agent` session processes while excluding non-session utility subcommands (`login`, `logout`, `status`, `mcp`, `about`, `--version`, `--help`).
- Read local Cursor CLI SQLite chat stores (`~/.cursor/chats/<workspaceHash>/<chatId>/store.db`) and JSON or JSONL metadata and transcripts under `~/.cursor/chats/` and `~/.cursor/projects/` in strict read-only mode with bounded `(path, mtimeMs, size)` caching.
- Match live processes to local stores by whole-token session ID first, then newest-first `cwd` and recency fallback with a start-time skew guard (`mtimeMs >= startedAtMs - 2000`).
- Enrich matching sessions with read-only `.delivery/` run, key, MR, and run token metadata when applicable.
- Implement `SessionProvider.stopSession(id)` and `defaultKillProcessTree(pid)` (`SIGTERM`, bounded wait, `SIGKILL`) with strict ID, PID, self-PID, ancestor, and process-group safety guards.
- Register `createCursorCliProvider` in `defaultProviders()` in `factory/scripts/monitor-server.ts`.

## Scope Boundary with LOCAL-2

`LOCAL-6` owns `SessionProvider.stopSession` for Cursor CLI process-tree termination. `LOCAL-2` owns the HTTP stop routes and UI `Kill` and `Kill All` controls.

## Capabilities

### Modified Capabilities

- `agent-session-monitor`: Add the local Cursor CLI session provider (`cursor-cli`) to default monitor providers with read-only chat store inspection, `.delivery/` linkage, safe local process-tree termination, and clean `absent` reporting when Cursor CLI is not installed.

## Impact

- Adds `factory/scripts/cursor-cli-provider.ts` and `factory/scripts/cursor-cli-provider.test.ts`.
- Updates `factory/scripts/monitor-server.ts` (extracting and exporting `defaultProviders`) and `factory/scripts/monitor-server.test.ts`.
- Introduces no third-party dependencies (uses Bun's built-in `bun:sqlite`, `Bun.spawn`/`Bun.spawnSync`, and Node standard library modules).
- Keeps `~/.cursor/` and `.delivery/` strictly read-only.
