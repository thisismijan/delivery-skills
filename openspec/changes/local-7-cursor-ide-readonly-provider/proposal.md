# Proposal: Cursor IDE read-only session provider

## Why

Operators run coding agents inside the Cursor IDE while other local and cloud agents work in parallel. The agent session monitor must show active Cursor IDE chats for full visibility without exposing unsafe stop actions that could close the editor.

## What Changes

- Add a read-only Cursor IDE provider (`factory/scripts/cursor-ide-provider.ts`). It reads active composer sessions from `state.vscdb` across macOS, Linux, and Windows.
- Extend `SessionRuntime` in `factory/scripts/monitor-types.ts` to allow `"ide"` and extend `ProviderMode` to allow `"degraded"`, then add `"ide"` to the runtime filter in `factory/scripts/monitor-ui.ts`.
- Register `createCursorIdeProvider` in `factory/scripts/monitor-server.ts` so the default monitor aggregates Cursor IDE sessions alongside `.delivery/` workers.
- Report every Cursor IDE session with `provider: "cursor-ide"`, `runtime: "ide"`, `tokens: { available: false, reason }`, and `capabilities: { canKill: false, killReason: "Cursor IDE sessions are read-only" }`.
- Omit `stopSession` on the Cursor IDE provider so per-agent `Kill` stays disabled and `Kill All` skips Cursor IDE rows at the `LOCAL-2` stop boundary.
- Return `mode: "absent"` when `state.vscdb` files do not exist. Return `mode: "degraded"` or `"failed"` with a sanitized warning on locked or corrupt databases. Write zero bytes to Cursor directories.

## Capabilities

### New Capabilities

- `agent-session-monitor`: Cursor IDE read-only session discovery, bounded zero-write `state.vscdb` access, unavailable token and non-killable capability reporting, and safe exclusion from `LOCAL-2` stop controls.

### Modified Capabilities

- None.

## Impact

- Adds `factory/scripts/cursor-ide-provider.ts` and `factory/scripts/cursor-ide-provider.test.ts`.
- Updates `factory/scripts/monitor-types.ts`, `factory/scripts/monitor-ui.ts`, `factory/scripts/monitor-server.ts`, and their colocated tests for `"ide"` runtime, `"degraded"` provider mode, and default provider registration.
- Uses Bun built-in `bun:sqlite`, Node standard library `fs`, `os`, and `path`, and existing `zod`. Introduces no new third-party dependencies.
- Out of scope: stopping individual Cursor IDE chats and stopping the Cursor IDE process.
