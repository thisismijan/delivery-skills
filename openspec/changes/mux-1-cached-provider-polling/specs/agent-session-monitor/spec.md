## ADDED Requirements

### Requirement: Per-provider TTL cache and in-flight poll deduplication
The monitor server SHALL cache each registered provider's `listSessions` result per provider with default TTLs of `30_000` ms for `cursor-cloud` and `5_000` ms for local providers (injectable via optional `providerCacheTtlMs` and `defaultProviderTtlMs` options on `startMonitorServer`), deduplicate concurrent in-flight polls for the same provider across `/api/sessions`, `/api/collisions`, `/api/timeline`, and background sweeps, and support `GET /api/sessions?refresh=1` to bypass the server TTL cache while still honoring active provider 429 backoff windows. Stop routes and `refresh=1` SHALL start a fresh poll, `failed` results SHALL NOT be cached, and a poll that began before a successful stop or follow-up SHALL NOT be reused.

#### Scenario: Repeated requests within provider TTLs serve cached snapshots without duplicate upstream calls
- **GIVEN** a monitor server with a `cursor-cloud` provider (30s default TTL) and a local provider (5s default TTL)
- **WHEN** two `GET /api/sessions` requests arrive within 5 seconds, a third arrives at 6 seconds, and a fourth arrives at 31 seconds
- **THEN** the second request serves both providers from cache, the third refreshes only the local provider while keeping `cursor-cloud` cached, and the fourth refreshes `cursor-cloud` after its 30s TTL expires

#### Scenario: Concurrent requests across endpoints coalesce onto one in-flight poll per provider
- **GIVEN** a provider whose `listSessions` call is still pending
- **WHEN** parallel requests hit `GET /api/sessions`, `GET /api/collisions`, and `GET /api/timeline`
- **THEN** the provider's `listSessions` is invoked only once and all callers receive the resolved snapshot

#### Scenario: Explicit refresh=1 bypasses server cache TTL except during active 429 backoff
- **GIVEN** a cached provider snapshot within its TTL
- **WHEN** a client requests `GET /api/sessions?refresh=1`
- **THEN** healthy providers are re-polled immediately bypassing the TTL cache, while a `cursor-cloud` provider in active HTTP 429 backoff skips upstream network calls and continues serving its degraded cached sessions

#### Scenario: Stop routes act on a fresh snapshot
- **GIVEN** a cached snapshot, or a poll already in flight, that predates a newly started session
- **WHEN** an operator calls a stop route within the provider TTL
- **THEN** the provider is polled again, the new session can be stopped, and later reads do not reuse data from before the stop

#### Scenario: Emergency Stop reports partial discovery
- **GIVEN** a provider is `degraded` or `failed`
- **WHEN** an operator calls Emergency Stop with sessions selected
- **THEN** the results include a `skipped` item naming that provider, because session discovery may be incomplete

### Requirement: Cached and degraded data never drives burn rates or auto-stop
The monitor SHALL sample cost telemetry only at the time provider data was fetched, and SHALL NOT mark a session of a `degraded` provider as stalled or spinning.

#### Scenario: Cached replays add no burn-rate sample
- **GIVEN** a cached `cursor-cloud` result and a local provider that re-polls more often
- **WHEN** `GET /api/sessions` is served again inside the cloud TTL
- **THEN** the cloud burn rate is unchanged

#### Scenario: A rate-limited provider is not auto-stopped
- **GIVEN** `autoStopSpinning` is enabled and `cursor-cloud` is serving `degraded` sessions
- **WHEN** a guardrail sweep runs after the stall limit
- **THEN** no cloud session is stopped, and its stall clock restarts when fresh data returns

#### Scenario: A late degraded evaluation is ignored by history
- **GIVEN** the tracker holds a newer healthy sample for a session
- **WHEN** an older `degraded` evaluation of that session arrives
- **THEN** it reports the session as neither stalled nor spinning and leaves the newer history unchanged

### Requirement: Cursor Cloud HTTP 429 backoff and stale-while-revalidate
When the Cursor Cloud API returns HTTP `429` from the agent list or a usage lookup, the `cursor-cloud` provider SHALL parse the `Retry-After` header (integer seconds or HTTP-date, clamped to `15s..300s`, defaulting to `60s` when absent or invalid), enter a backoff window until `now + backoffMs`, skip upstream fetches until backoff expires, retain the last known good session list, and return `mode: "degraded"` with a credential-scrubbed single-line rate-limit notice. When no prior successful snapshot exists, it SHALL return `mode: "failed"` with a scrubbed single-line notice.

#### Scenario: HTTP 429 with Retry-After retains last-good sessions in degraded mode until backoff expires
- **GIVEN** `cursor-cloud` previously listed active sessions successfully and a subsequent upstream call returns HTTP `429` with `Retry-After: 45`
- **WHEN** `listSessions` runs during the 45-second backoff window and then again after 45 seconds when upstream recovers with HTTP `200`
- **THEN** during backoff no upstream fetch runs and the provider returns `mode: "degraded"` with the last known good sessions and a scrubbed single-line notice, and after backoff expires it fetches upstream and returns `mode: "available"`

#### Scenario: HTTP 429 without Retry-After uses bounded default backoff and handles missing prior snapshot
- **GIVEN** `cursor-cloud` receives HTTP `429` without a `Retry-After` header (or with an out-of-range/invalid value) and has no prior successful snapshot
- **WHEN** `listSessions` runs
- **THEN** backoff defaults to 60s (or clamps valid values to `15s..300s`), no credential material leaks into the notice, and the provider returns `mode: "failed"` with an empty session list while skipping upstream fetches until backoff expires

#### Scenario: A session stopped during backoff is not offered for stop again
- **GIVEN** `cursor-cloud` is serving cached sessions during backoff, or a poll is already in flight
- **WHEN** a stop for one of those sessions succeeds
- **THEN** replays and that older poll report it `idle` with `canKill: false` until a newer fetch from upstream replaces them

#### Scenario: A poll begun under a previous API key leaves no state behind
- **GIVEN** a poll is in flight when `CURSOR_API_KEY` changes
- **WHEN** that poll resolves
- **THEN** the new key sees none of its sessions, backoff or usage-route state

### Requirement: Visibility-aware 10s dashboard auto-refresh and manual force-refresh
The dashboard UI SHALL default auto-refresh cadence to `10` seconds (`10000` ms) with label `Auto-refresh 10s`, cancel and skip background polls while `document.hidden === true`, trigger an immediate refresh and resume the 10-second schedule on `visibilitychange` when returning to visible with auto-refresh active, and append `refresh=1` when the operator clicks the manual `Refresh` button, using `textContent`-only DOM updates.

#### Scenario: Auto-refresh pauses while hidden and resumes immediately on visibility restore
- **GIVEN** the dashboard loads with `Auto-refresh 10s` enabled
- **WHEN** the tab transitions to `document.hidden === true` and later transitions back to `document.hidden === false`
- **THEN** the initial timer uses a 10,000 ms delay, no background polls schedule or fire while hidden, and returning to visible triggers an immediate `/api/sessions` fetch and resumes the 10,000 ms schedule

#### Scenario: Manual Refresh button bypasses server TTL cache via refresh=1
- **GIVEN** the dashboard is loaded
- **WHEN** the operator clicks the `Refresh` button
- **THEN** the UI fetches `/api/sessions?refresh=1` (preserving active filters) without using any HTML-injecting DOM APIs
