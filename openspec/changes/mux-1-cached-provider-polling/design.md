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
  - When an upstream poll is already in flight for that provider, a non-bypass read awaits and shares it instead of starting a duplicate poll.
  - `mode: "failed"` results are never cached, so one timeout or HTTP 500 does not hide sessions for a whole TTL. A persistently failing provider is therefore re-polled on each read.
  - When a provider reports an active `getBackoffUntilMs?.()` earlier than `nowMs + ttlMs`, cap `expiresAtMs` at `backoffUntilMs` so recovery happens as soon as the backoff window elapses rather than waiting out the full server TTL.
- `GET /api/sessions?refresh=1` and all three stop routes (`/api/emergency-stop`, `/api/sessions/kill-all`, `/api/sessions/:id/kill`) set `bypassCache = true`. A bypass read starts its own poll and never joins one that began before the request; provider-internal 429 backoff still applies.
- `invalidateProvider` bumps a per-provider generation, drops the cache entry, and detaches the in-flight poll. A poll writes the cache only if its generation is still current. It runs after a successful session stop or follow-up, and for every provider when a system emergency stop reports `stopped`.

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
- On full successful list, save `lastGoodSessions = sessions`. A poll that resolves after a newer one never replaces its sessions or clears its backoff; expired backoff is cleared at the start of a poll.
- HTTP `429` from `/v0/agents/{id}/usage` aborts the remaining lookups, enters the same backoff (`Math.max` with any existing window), keeps the fetched session list for the window, and returns `mode: "degraded"`.
- Expose optional `getBackoffUntilMs(): number` on `SessionProvider` so `monitor-server` can align cache expiry with shorter backoff windows without adding extra fields to `listSessions` payloads.

### 3. Cost and guardrail inputs (`monitor-cost.ts`, `monitor-server.ts`)
- `costTracker.evaluate` receives the time each session was actually fetched (`observedAtMs`). A cached replay has the same time, so it adds no sample. This is per provider: a global fetch counter would still re-sample cached `cursor-cloud` data whenever a 5s local provider refreshed.
- Sessions of a `degraded` provider are passed as `degradedSessionIds`: no new sample, never stalled or spinning, so never auto-stopped. The stall clock restarts on recovery.
- This also applies to the local `degraded` modes (`cursor-ide`, `claude-desktop` parse warnings). Their sessions cannot be stopped, but they raise no stall or spin alerts while degraded.

### 4. Visibility-aware 10s UI polling (`monitor-ui.ts`)
- Change `AUTO_REFRESH_INTERVAL_MS` to `10000` and update the toggle label to `Auto-refresh 10s`.
- Guard `scheduleNext()` and its timeout callback with `isDocumentHidden()` (`document.hidden === true`) so timers are cleared and never scheduled or executed while the tab is hidden.
- Register a `visibilitychange` listener on `document`:
  - When hidden: cancel any pending refresh timer.
  - When visible again and `state.autoRefresh` is enabled: invoke `refresh()` immediately (which also resumes the 10s schedule on settle).
- Clicking the manual `Refresh` button calls `refresh({ force: true })`, appending `refresh=1` to `/api/sessions` query parameters.
- All DOM updates remain strictly `textContent`-only with zero HTML-injecting APIs.
