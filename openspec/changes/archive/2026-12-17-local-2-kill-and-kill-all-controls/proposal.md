# Proposal: Per-agent Kill and filter-aware Kill All controls

## Why

Runaway agents waste time and money. Operators need to stop one session or many from the monitor, and a stop must hit only the sessions the operator confirmed, never one that started a moment later.

## What Changes

- Add `stopSession(sessionId)` to the delivery worker provider. It stops the sandbox worker container through the existing `sandbox-run.ts` stop path and never writes `.delivery/runs/`, `.delivery/workers/`, or `.delivery/packets/`.
- Add `POST /api/sessions/:id/kill` and `POST /api/sessions/kill-all` to the localhost monitor server, with `Content-Type` and `Origin` checks on every `POST`.
- Add a per-card `Kill` button, a header `Kill All` button, confirmation dialogs, and a result banner of stopped, skipped, and failed counts to the dashboard.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: adds confirmed single and bulk stop controls.

## Impact

- Edits `factory/scripts/delivery-worker-provider.ts`, `factory/scripts/monitor-server.ts`, `factory/scripts/monitor-ui.ts`, and their tests.
- Reuses `stopSandbox` and `loadSandbox` from `factory/scripts/sandbox-run.ts` and `assertSafeRunId` from `factory/scripts/run-spend.ts`.
- External-provider stop handlers are out of scope; those providers set `canKill: false` until they supply `stopSession`.
