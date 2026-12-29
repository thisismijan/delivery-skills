## 1. Tests (Red Gate)

- [x] 1.1 Add unit tests in `factory/scripts/cursor-cloud-provider.test.ts` covering HTTP 429 with integer `Retry-After`, HTTP-date `Retry-After`, missing/invalid/out-of-range `Retry-After` clamping (`15s..300s`, default `60s`), skipping upstream fetches during backoff, retaining last-good sessions in `degraded` mode, returning `failed` when no prior good snapshot exists, recovery after backoff expires, and credential scrubbing.
- [x] 1.2 Add unit tests in `factory/scripts/monitor-server.test.ts` covering per-provider TTL cache (`cursor-cloud` 30s, local providers 5s), injectable `providerCacheTtlMs` / `defaultProviderTtlMs`, concurrent in-flight deduplication across `/api/sessions`, `/api/collisions`, and `/api/timeline`, and `GET /api/sessions?refresh=1` cache bypass vs active 429 backoff.
- [x] 1.3 Add unit tests in `factory/scripts/monitor-ui.test.ts` covering `Auto-refresh 10s` label and `10000` ms interval, pausing/cancelling timers while `document.hidden === true`, immediate refresh on `visibilitychange` back to visible (only when auto-refresh is enabled), and `refresh=1` on manual `Refresh` button click.

## 2. Implementation (Green Gate)

- [x] 2.1 Implement `parseRetryAfterMs`, HTTP 429 backoff window, stale-while-revalidate `lastGoodSessions`, and `getBackoffUntilMs` in `factory/scripts/cursor-cloud-provider.ts` (and optional `getBackoffUntilMs` on `SessionProvider` in `factory/scripts/monitor-types.ts`).
- [x] 2.2 Implement per-provider TTL cache, in-flight poll coalescing, `providerCacheTtlMs` / `defaultProviderTtlMs` options, `refresh=1` query support, and post-kill cache invalidation in `factory/scripts/monitor-server.ts`.
- [x] 2.3 Implement 10s default auto-refresh cadence, `document.hidden` / `visibilitychange` pause & resume, and manual `Refresh` button `refresh=1` parameter in `factory/scripts/monitor-ui.ts`.

## 3. Verification

- [x] 3.1 Run `bun run check` and targeted `bun test` suites inside `factory/` with 100% pass rate.

## 4. MR !140 review fixes

- [x] 4.1 Add regression tests for stop-route freshness, in-flight invalidation, failed-result caching, degraded guardrail safety, usage 429 backoff, and cached burn rates.
- [x] 4.2 Fix `monitor-server.ts`, `cursor-cloud-provider.ts`, and `monitor-cost.ts`.
