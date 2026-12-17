# Proposal: OpenAI Codex CLI local session provider

## Why

Operators run the OpenAI Codex CLI locally beside other agents, but the monitor cannot show those sessions. They cannot inspect metrics or stop a session from one place. Codex writes rollout logs, so the monitor can read them without any Codex-side change.

## What Changes

- Add `createCodexCliProvider(...)` (provider id `codex-cli`, runtime `local`) that discovers rollout logs under `<codexDir>/sessions/**/rollout-*.jsonl` and matches them to live `codex` processes.
- Report duration, assigned task, live activity, and token totals that never decrease across context compactions.
- List only rollout logs matched to a live process, so older logs are never shown as active or killable.
- Add `SessionProvider.stopSession`, which stops the matched local process tree and returns a structured `{ ok, message }`. Scope boundary: LOCAL-5 owns this provider-side stop. LOCAL-2 owns the HTTP stop routes and the UI `Kill` / `Kill All` controls that call `stopSession` and show the result banner.
- Guard `cwd` matching by process start time and skip utility subcommands, and cache rollout heads and parse appended bytes only, so 3-second refreshes stay cheap.
- Link a session to `.delivery/` worker data, read-only, when its working directory matches a delivery worker.
- Register the provider in the default providers of `monitor-server.ts`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: adds the Codex CLI local session provider.

## Impact

- New `factory/scripts/codex-cli-provider.ts` and its test.
- `factory/scripts/monitor-server.ts` registers the provider.
- No new dependencies. Codex logs and `.delivery/` data are only read. Out of scope: Codex cloud tasks and OpenAI billing reports.
