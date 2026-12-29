# Design: Rolling-Window Burn-Rate Smoothing and Accurate Provider Pricing Notes

## Context

`factory/scripts/monitor-cost.ts` tracks per-session token telemetry (`SessionCostTelemetry`), aggregate monthly spend (`CostSummary`), and spinning/stalled heuristics via `createCostTracker`. Poll intervals can be short (1-3s) or bursty when transcripts flush in batches.

## Decisions

### 1. Bounded rolling sample window in `SessionPollState`

Add a `samples: BurnRateSample[]` (`{ atMs: number; totalTokens: number }`) array to `SessionPollState` and two optional fields on `CostTrackerOptions`:

- `minBurnRateWindowMs` (default `30_000` ms): minimum elapsed span between oldest retained sample and latest sample before returning a numeric `tokensPerMinute`.
- `burnRateWindowMs` (default `300_000` ms, floored at `minBurnRateWindowMs`): rolling retention horizon; samples with `atMs < nowMs - burnRateWindowMs` are pruned on each forward poll.

To guarantee bounded memory even under high-frequency polling without truncating the time span, keep a cap (`MAX_BURN_RATE_SAMPLES = 512`) and thin every other interior sample (preserving the oldest and newest endpoints) if the cap is exceeded.

### 2. Rate computation and inactive-session suppression

- If `session.status !== "active"` (`"idle"` or `"finished"`):
  - Always return `tokensPerMinute: null`.
  - On non-stale polls, clear `samples = []` so idle time never dilutes a later active window and delayed token flushes on idle/finished sessions never emit a burn rate.
  - Inactive sessions contribute `0` to `costSummary.activeTokensPerMinute` (omitted from `activeRateSum` / `hasActiveRate`).
- If `session.status === "active"`:
  - If `isStaleOutOfOrder` (`dtMs < 0`): preserve `history` untouched (never corrupt `samples` or stuck-activity tracking) and return `prev.tokensPerMinute`.
  - If `currentTokens === null`: clear `samples = []` and return `tokensPerMinute: null`.
  - Otherwise, prune samples older than `nowMs - burnRateWindowMs`; if the last sample has `atMs === nowMs`, update its `totalTokens` in place, else append `{ atMs: nowMs, totalTokens: currentTokens }` (thinning interior samples if over `MAX_BURN_RATE_SAMPLES`).
  - Let `oldest = samples[0]`, `newest = samples[samples.length - 1]`, `spanMs = newest.atMs - oldest.atMs`.
  - If `spanMs < minBurnRateWindowMs`, emit `tokensPerMinute: null`.
  - Otherwise, emit `roundRate((Math.max(0, newest.totalTokens - oldest.totalTokens) / spanMs) * 60_000)`.

### 3. Spinning/stalled thresholds preserved

Stuck-activity tracking (`sameActivitySinceMs`, `sameActivityPolls`, `tokensAtSameActivityStart`, `minBurnWindowMs`, `minBurnTokensWhileStuck`, `highBurnTokensPerMinute`, `maxPollGapMs`) continues to compute sustained burn over unchanged activity independently of the rolling `samples` array.

### 4. Accurate `cursor-ide` pricing note

Update `PROVIDER_PRICING_PER_MILLION["cursor-ide"].note` (leaving all `...DEFAULT_PRICING` numeric USD rates unchanged) to:

`"Cursor IDE default blended baseline ($3/$15 per 1M in/out, $6 blended) applied to reported context or transcript tokens when available"`

## Risks / Trade-offs

- First poll and the initial `<30s` of a newly active session report `tokensPerMinute: null` instead of a noisy `totalTokens / durationSeconds` estimate; `monitor-ui.ts` already guards `typeof s.cost.tokensPerMinute === "number" && s.cost.tokensPerMinute > 0`.
