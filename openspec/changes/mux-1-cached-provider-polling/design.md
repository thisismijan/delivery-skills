# Design: Cached Provider Polling, HTTP 429 Backoff, and Visibility-Aware Refresh

## Context

The monitor server aggregates seven providers (`delivery`, `cursor-cloud`, `claude-code`, `claude-desktop`, `codex-cli`, `cursor-cli`, `cursor-ide`) via `aggregateSessions`. A single browser refresh cycle fires `/api/sessions`, `/api/collisions`, and optionally `/api/timeline`, while a background guardrail sweep may run concurrently. Without caching or coalescing, `cursor-cloud` receives bursts of upstream `/v0/agents` requests and hits HTTP 429, wiping out active cloud sessions when `listSessions` returns `mode: "failed"` with `sessions: []`.

## Decisions

### 1. Server-side per-provider TTL cache + in-flight coalescing (`monitor-server.ts`)
- Maintain two maps inside `startMonitorServer`:
  - `providerCache: Map<string, { atMs: number; expiresAtMs: number; result: ProviderListResult }>`
  - `inFlightByProvider: Map<string, Promise<ProviderListResult>>`
- Default TTLs: `cursor-cloud` = `30_000` ms, all other providers = `5_000` ms.
- Both are configurable through optional `providerCacheTtlMs?: Readonly<Record<string, number>>` and `defaultProviderTtlMs?: number` on `startMonitorServer` so unit tests with controlled clocks can exercise exact TTL boundaries or disable caching.
- Wrap each `SessionProvider` via a lightweight polling helper that `getSnapshot(currentNow, { bypassCache })` passes to `aggregateSessions`:
  - When `!bypassCache && ttlMs > 0` and `nowMs >= cached.atMs && nowMs < cached.expiresAtMs`, return `cached.result` with zero upstream calls.
  - When an upstream poll is already in flight for that provider, await and share the existing promise instead of starting a duplicate poll.
  - When a provider reports an active `getBackoffUntilMs?.()` earlier than `nowMs + ttlMs`, cap `expiresAtMs` at `backoffUntilMs` so recovery happens as soon as the backoff window elapses rather than waiting out the full server TTL.
- `GET /api/sessions?refresh=1` sets `bypassCache = true`, bypassing server-side TTL cache while still coalescing concurrent in-flight fetches and deferring to provider-internal 429 backoff.
- On successful `killSession`, delete that provider's cache entry so subsequent snapshots immediately reflect the stopped state.

### 2. Cursor Cloud HTTP 429 backoff + stale-while-revalidate (`cursor-cloud-provider.ts`)
- Add `parseRetryAfterMs(headerValue, nowMs)`:
  - Accepts integer seconds (`/^\d+$/`) or RFC HTTP-date (`Date.parse`).
  - Clamps valid parsed durations to `[15_000, 300_000]` ms (`15s..300s`).
  - Falls back to `60_000` ms (`60s`) when absent, blank, negative, float, or unparseable.
- Track `lastGoodSessions: AgentSession[] | null` and `backoffUntilMs: number` per provider instance (reset if `CURSOR_API_KEY` changes or becomes absent).
- At the top of `listSessions(now)`: if `backoffUntilMs > 0 && nowMs < backoffUntilMs`, skip upstream fetches and return:
  - `mode: "degraded"` with a scrubbed single-line notice (`Cursor API rate-limited (HTTP 429); showing cached sessions, retrying in <N>s`) and cloned `lastGoodSessions` when a prior successful snapshot exists;
  - `mode: "failed"` with a scrubbed single-line notice and `sessions: []` when no prior successful snapshot exists.
- On HTTP `429` during pagination, compute `backoffMs = parseRetryAfterMs(res.headers.get("retry-after"), nowMs)`, set `backoffUntilMs = nowMs + backoffMs`, and return the same `degraded` (with `lastGoodSessions`) or `failed` (when `lastGoodSessions === null`) result.
- On full successful list, save `lastGoodSessions = sessions` and clear `backoffUntilMs = 0`.
- Expose optional `getBackoffUntilMs(): number` on `SessionProvider` so `monitor-server` can align cache expiry with shorter backoff windows without adding extra fields to `listSessions` payloads.

### 3. Visibility-aware 10s UI polling (`monitor-ui.ts`)
- Change `AUTO_REFRESH_INTERVAL_MS` to `10000` and update the toggle label to `Auto-refresh 10s`.
- Guard `scheduleNext()` and its timeout callback with `isDocumentHidden()` (`document.hidden === true`) so timers are cleared and never scheduled or executed while the tab is hidden.
- Register a `visibilitychange` listener on `document`:
  - When hidden: cancel any pending refresh timer.
  - When visible again and `state.autoRefresh` is enabled: invoke `refresh()` immediately (which also resumes the 10s schedule on settle).
- Clicking the manual `Refresh` button calls `refresh({ force: true })`, appending `refresh=1` to `/api/sessions` query parameters.
- All DOM updates remain strictly `textContent`-only with zero HTML-injecting APIs.
