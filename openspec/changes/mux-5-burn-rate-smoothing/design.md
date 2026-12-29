# Design: Rolling-Window Burn-Rate Smoothing and Accurate Provider Pricing Notes

## Context

`factory/scripts/monitor-cost.ts` tracks per-session token telemetry (`SessionCostTelemetry`), aggregate monthly spend (`CostSummary`), and spinning/stalled heuristics via `createCostTracker`. Poll intervals can be short (1-3s) or bursty when transcripts flush in batches.

## Decisions

### 1. Bounded rolling sample window in `SessionPollState`

Add a `samples: BurnRateSample[]` (`{ atMs: number; totalTokens: number; risenTokens: number }`) array to `SessionPollState` and two optional fields on `CostTrackerOptions`:

- `minBurnRateWindowMs` (default `30_000` ms): minimum elapsed span between oldest retained sample and latest sample before returning a numeric `tokensPerMinute`.
- `burnRateWindowMs` (default `300_000` ms, floored at `minBurnRateWindowMs`): rolling retention horizon; samples with `atMs < nowMs - burnRateWindowMs` are pruned on each forward poll.

To bound memory under high-frequency polling without truncating the time span, cap the samples at `MAX_BURN_RATE_SAMPLES = 512` by time density, not by index:

- `bucketMs = max(1, floor(burnRateWindowMs / (MAX_BURN_RATE_SAMPLES - 2)))`.
- When at least two samples are retained and `nowMs - samples[length - 2].atMs < bucketMs`, overwrite the newest sample instead of appending. The oldest sample is never overwritten by this rule.
- Uneven spacing (for example pairs of polls 1ms apart, once per bucket) can still exceed the cap. In that case remove the one interior sample whose two neighbours are closest in time, preferring the newer one on ties. Both endpoints stay, and sparse samples near the oldest one are not erased.

Index halving was rejected: repeated halving erases older samples during a burst, so the retained span can collapse below `minBurnRateWindowMs` when the oldest sample expires.

### Positive-step accumulation

`totalTokens` is not monotonic. Cursor IDE context compaction lowers `contextTokensUsed`, for example. The rate therefore counts only positive steps between consecutive observations.

Each sample stores `risenTokens`, the running sum of those positive steps: `previous.risenTokens + max(0, totalTokens - previous.totalTokens)`. The rolling delta is `newest.risenTokens - oldest.risenTokens`, which is the sum of positive adjacent steps across the retained window.

A running sum is used instead of re-adding `totalTokens` differences between retained samples because capping removes intermediate samples. With `100k -> 120k -> 20k` collapsed into one bucket, differences between retained samples would lose the rise to `120k`.

### 2. Rate computation and inactive-session suppression

- If `session.status !== "active"` (`"idle"` or `"finished"`):
  - Always return `tokensPerMinute: null`.
  - On non-stale polls, clear `samples = []` so idle time never dilutes a later active window and delayed token flushes on idle/finished sessions never emit a burn rate.
  - Inactive sessions contribute `0` to `costSummary.activeTokensPerMinute` (omitted from `activeRateSum` / `hasActiveRate`).
- If `session.status === "active"`:
  - If `isStaleOutOfOrder` (`dtMs < 0`): preserve `history` untouched (never corrupt `samples` or stuck-activity tracking) and return `prev.tokensPerMinute`.
  - If `currentTokens === null`: clear `samples = []` and return `tokensPerMinute: null`.
  - Otherwise, prune samples older than `nowMs - burnRateWindowMs`; add the new observation, overwriting the newest sample when it has `atMs === nowMs` or falls in the same time bucket (see Decision 1), else appending.
  - Let `oldest = samples[0]`, `newest = samples[samples.length - 1]`, `spanMs = newest.atMs - oldest.atMs`.
  - If `spanMs < minBurnRateWindowMs`, emit `tokensPerMinute: null`.
  - Otherwise, emit `roundRate(((newest.risenTokens - oldest.risenTokens) / spanMs) * 60_000)`.

### 3. Spinning/stalled thresholds preserved

Stuck-activity tracking (`sameActivitySinceMs`, `sameActivityPolls`, `tokensAtSameActivityStart`, `minBurnWindowMs`, `minBurnTokensWhileStuck`, `highBurnTokensPerMinute`, `maxPollGapMs`) continues to compute sustained burn over unchanged activity independently of the rolling `samples` array.

### 4. Accurate `cursor-ide` pricing note

Update `PROVIDER_PRICING_PER_MILLION["cursor-ide"].note` (leaving all `...DEFAULT_PRICING` numeric USD rates unchanged) to:

`"Cursor IDE default blended baseline ($3/$15 per 1M in/out, $6 blended) applied to reported context or transcript tokens when available"`

## Risks / Trade-offs

- First poll and the initial `<30s` of a newly active session report `tokensPerMinute: null` instead of a noisy `totalTokens / durationSeconds` estimate; `monitor-ui.ts` already guards `typeof s.cost.tokensPerMinute === "number" && s.cost.tokensPerMinute > 0`.
