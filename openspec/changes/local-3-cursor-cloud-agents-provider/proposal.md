# Proposal: Cursor and Grok Build Cloud Agents session provider

## Why

Operators run Cursor and Grok Build Cloud Agents beside local agents, but the monitor only shows `.delivery/` workers. Those cloud agents cannot be inspected or stopped together with the rest.

## What Changes

- Add a `cursor-cloud` session provider that lists Cloud Agents through the Cursor Cloud Agents API using `CURSOR_API_KEY`, mapping each to a normalized `AgentSession` with runtime `cloud`.
- Report token usage when the API supplies it, and `Unavailable` when it is missing or the plan returns `403 feature_unavailable`.
- Support remote stop of a Cloud Agent without exposing the API key to the UI or logs.
- Follow `nextCursor` pagination (bounded) and bound token lookups to one shared deadline so a slow usage endpoint never stalls a refresh.
- Register the provider in the monitor server's default provider list.

## Stop boundary

LOCAL-3 implements `SessionProvider.stopSession` for remote Cloud Agent stop without exposing `CURSOR_API_KEY`. LOCAL-2 owns the HTTP stop routes and the UI `Kill` / `Kill All` controls that invoke `stopSession`; LOCAL-3 adds no routes or UI.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: adds the Cursor Cloud Agents provider requirement.

## Impact

- New `factory/scripts/cursor-cloud-provider.ts` and colocated test; one-line registration in `factory/scripts/monitor-server.ts`.
- No new dependencies. No network calls unless `CURSOR_API_KEY` is set. Out of scope: billing forecasts and Keychain cookie reading.
