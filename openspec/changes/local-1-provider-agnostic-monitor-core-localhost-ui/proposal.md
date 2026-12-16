# Proposal: Provider-agnostic agent session monitor core, localhost UI, and delivery worker view

## Why

Operators run parallel `/delivery` workers and multi-host AI coding agents, yet the delivery stack has no live visual monitor to inspect active sessions, runtime duration, assigned tasks, current activity, and token usage in one place. Establishing a provider-agnostic session contract and localhost Bun web UI for `.delivery/` workers creates the shared foundation that later kill controls and external host providers plug into without changing the UI.

## What Changes

- Introduce a provider-agnostic `SessionProvider` contract and normalized `AgentSession` snapshot model (with explicit `canKill`, `hasTokens`, and `hasLiveActivity` capability flags and `available` / `absent` / `failed` provider status reporting).
- Add a `.delivery/` worker session provider that reads active, idle, and finished workers from `.delivery/workers/<run-id>/dispatch.json`, worker journals, `.delivery/runs/` ledgers (read-only), and optional `.spend.json` records.
- Add a localhost-only (`127.0.0.1`) Bun web server and compact, figures-first dark dashboard UI displaying normalized sessions, provider and run filters, capability badges, token usage (or `Unavailable` with reason), and non-blocking provider status notices.

## Capabilities

### New Capabilities

- `agent-session-monitor`: Provider-agnostic live session aggregation, `.delivery/` worker session reading, and a localhost-only (`127.0.0.1`) Bun web UI that displays running duration, assigned task, current activity, token usage, filters, and capability badges without mutating `.delivery/runs/` ledgers or resume packets.

### Modified Capabilities

- None.

## Impact

- Adds four new TypeScript modules: `factory/scripts/monitor-types.ts` (new), `factory/scripts/delivery-worker-provider.ts` (new), `factory/scripts/monitor-ui.ts` (new), and `factory/scripts/monitor-server.ts` (new), plus colocated Bun tests, which are covered automatically by `factory/tsconfig.json`, Biome lint checks, `bun test`, and `install.sh`.
- Reuses existing read-side seams from `factory/scripts/worker-watch.ts` (`watchWorkers`, `WorkerDispatch`, `journalStatus`, `isTerminalStatus`), `factory/scripts/run-spend.ts` (`readSpend`, `assertSafeRunId`), `factory/scripts/improvement-state.ts` (`resolveStateRoot`), `factory/scripts/config.ts` (`DEFAULT_WORKER_IDLE_MINUTES`), and `factory/scripts/sandbox-run.ts` (`loadSandbox`), keeping `.delivery/runs/` ledgers and resume packets strictly read-only.
- Introduces no new third-party runtime dependencies (uses Bun's built-in `Bun.serve`, Node standard library `fs`/`path`, and existing `zod`).
