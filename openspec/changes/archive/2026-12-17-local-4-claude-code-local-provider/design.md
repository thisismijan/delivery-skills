# Design: Claude Code local session provider

## Architecture

`factory/scripts/claude-code-provider.ts` exports `createClaudeCodeProvider(options)` returning a `SessionProvider` with `id: "claude-code"`. Options: `claudeDir` (default `~/.claude`), `repoRoot`, `stateRoot`, `env`, `isPidAlive`, `killProcessTree`, `idleLimitMinutes`.

- **Discovery.** Reads `<claudeDir>/sessions/*.json` (`pid`, `sessionId`, `cwd`, `startedAt` as epoch ms or ISO). Malformed files add a sanitized per-file warning. Session ids must match `/^[A-Za-z0-9][A-Za-z0-9_.-]*$/` and must not contain `..` before being used in a path (`isSafeId`).
- **Liveness.** `isPidAlive` defaults to `process.kill(pid, 0)`: true on success or `EPERM`, false otherwise. Dead PIDs are dropped, so they are neither active nor killable.
- **Transcripts.** `<claudeDir>/projects/<cwd with non-alphanumerics replaced by "-">/<sessionId>.jsonl` plus `<sessionId>/subagents/*.jsonl`; falls back to scanning project directories for the session file. Lines that fail to parse are skipped.
- **Tokens.** Assistant usage is keyed by `message.id`; the entry with the highest total wins. Input, output, cache read, and cache creation tokens are summed. No usage yields `available: false`.
- **Task and activity.** Task is the first non-meta user text prompt, sanitized and truncated. Activity is the latest assistant tool use (`Tool: <name>`) or text.
- **Status.** `idle` when the transcript has not changed for the idle limit (default `WORKER_IDLE_MINUTES` or 20), else `active`.
- **Delivery linkage.** Reads `<stateRoot>/workers/<run>/dispatch.json` read-only and matches a worker key to a path segment of the cwd (case-insensitive); sets `delivery` with `sandboxed: false`.
- **Stop.** Re-reads the session, requires a live positive-integer PID that is not the monitor's own, then calls `killProcessTree`. The default sends SIGTERM to the process and its descendants (and its group when it leads one), waits up to 5 seconds, then SIGKILLs survivors.

## Decisions

- LOCAL-4 owns `SessionProvider.stopSession` only; the HTTP stop routes and UI `Kill` / `Kill All` controls belong to LOCAL-2.
- PID liveness cannot prove the PID still belongs to Claude Code after reuse; accepted for a local, operator-only tool.
- Subagent transcripts are folded into the parent session rather than listed separately.
