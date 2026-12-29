# Proposal: Cached Provider Polling, HTTP 429 Backoff, and Visibility-Aware Refresh

## Why

The Agent Session Monitor server currently invokes every registered session provider's `listSessions` on every `/api/sessions`, `/api/collisions`, `/api/timeline`, and background guardrail sweep request without caching or in-flight deduplication. Meanwhile, the dashboard UI polls `/api/sessions` every 3 seconds even when the browser tab is hidden. This request rate triggers HTTP 429 rate limits from the Cursor Cloud API and causes active cloud sessions to vanish from the dashboard on rate-limit errors.

## What Changes

- **Per-provider TTL cache and in-flight deduplication in `factory/scripts/monitor-server.ts`:**
  - Cache provider `listSessions` snapshots per provider with default TTLs of `30_000` ms for `cursor-cloud` and `5_000` ms for local providers, injectable via `providerCacheTtlMs` and `defaultProviderTtlMs` options on `startMonitorServer`.
  - Deduplicate concurrent in-flight polls for the same provider so parallel `/api/sessions`, `/api/collisions`, `/api/timeline`, and guardrail sweeps share a single upstream call.
  - Support `GET /api/sessions?refresh=1` to bypass server-side TTL cache (while still honoring any active provider HTTP 429 backoff window) and invalidate a provider's cache entry after a successful session stop.
- **HTTP 429 backoff and stale-while-revalidate in `factory/scripts/cursor-cloud-provider.ts`:**
  - Detect HTTP `429` responses from the Cursor Cloud API, parse `Retry-After` (integer seconds or HTTP-date, clamped to `15s..300s`, defaulting to `60s` when absent or invalid), and enter a backoff window until `now + backoffMs`.
  - Skip upstream fetches during backoff, retain the last known good session list, and report `mode: "degraded"` with a credential-scrubbed single-line rate-limit notice (or `mode: "failed"` when no prior successful snapshot exists).
- **Visibility-aware 10s UI polling in `factory/scripts/monitor-ui.ts`:**
  - Raise default `Auto-refresh` cadence from `3s` to `10s` (`10000` ms) and update the toggle label to `Auto-refresh 10s`.
  - Pause scheduled background refreshes while `document.hidden === true`, listen for `visibilitychange`, trigger an immediate `refresh()` when returning to visible with auto-refresh active, and send `refresh=1` when clicking the manual `Refresh` button.

## Capabilities

### Modified Capabilities

- `agent-session-monitor`: Add per-provider TTL caching and in-flight deduplication on the monitor server, HTTP 429 backoff with stale-while-revalidate on the Cursor Cloud provider, and visibility-aware 10s polling with manual force-refresh in the dashboard UI.

## Impact

- Scoped to `factory/scripts/monitor-server.ts`, `factory/scripts/cursor-cloud-provider.ts`, `factory/scripts/monitor-ui.ts`, `factory/scripts/monitor-cost.ts`, `factory/scripts/monitor-types.ts` (optional `getBackoffUntilMs` hook), and their colocated unit tests.
- Preserves strict `127.0.0.1` loopback binding, CSRF/Origin/Host guards, `textContent`-only DOM construction, and credential scrubbing.

## Out of Scope

- SSE push server or WebSocket streaming.
- User-configurable per-provider cache TTL settings in the UI or CLI flags.
- Changes to Collision Radar matching/git cache TTL, Cursor Cloud pagination limits, usage timeout deadlines, stop-session endpoints, or menu-bar companion scripts.
