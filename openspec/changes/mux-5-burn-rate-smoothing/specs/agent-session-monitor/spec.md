# Spec Delta

## Purpose

Stabilize live session burn-rate telemetry in `monitor-cost.ts` with a rolling >=30s window, suppress burn rates on inactive sessions, and provide an accurate `cursor-ide` pricing baseline note.

## ADDED Requirements

### Requirement: Rolling-window burn-rate smoothing and inactive-session suppression
`createCostTracker` SHALL maintain a bounded rolling history of `{ atMs, totalTokens }` samples per session over a 5-minute retention window (pruning stale samples and preserving newer state on out-of-order `atMs < lastSample.atMs` calls). For an `"active"` session, `evaluate` SHALL emit `tokensPerMinute: null` while the span between the oldest retained sample and the latest sample is less than `minBurnRateWindowMs` (default `30_000` ms), and SHALL emit the non-negative rolling rate `(deltaTokens / spanMs) * 60_000` once the span is at least `minBurnRateWindowMs`. For any session with status `"idle"` or `"finished"`, `evaluate` SHALL always emit `tokensPerMinute: null` even if a token delta is observed, and SHALL exclude that session from `costSummary.activeTokensPerMinute`.

#### Scenario: Active session emits null below 30 seconds and smoothed rate at or above 30 seconds
- **GIVEN** an `"active"` session polled with token samples spanning less than 30 seconds (including sub-second batch flushes)
- **WHEN** `costTracker.evaluate` runs on polls under 30 seconds and then on polls at or past 30 seconds
- **THEN** `tokensPerMinute` is `null` for every poll whose retained window span is under 30 seconds, and once the span reaches at least 30 seconds `tokensPerMinute` equals the non-negative rolling rate across the retained window

#### Scenario: Idle and finished sessions always report null burn rate even with token deltas
- **GIVEN** sessions whose status is `"idle"` or `"finished"` that report increasing token counts across polls spanning more than 30 seconds alongside an `"active"` session
- **WHEN** `costTracker.evaluate` computes `sessionCosts` and `costSummary`
- **THEN** every `"idle"` and `"finished"` session reports `tokensPerMinute: null` and contributes zero to `costSummary.activeTokensPerMinute`

#### Scenario: Rolling window prunes samples older than 5 minutes and tolerates out-of-order calls
- **GIVEN** an `"active"` session polled across more than 5 minutes and receiving a stale out-of-order `evaluate` call (`dtMs < 0`)
- **WHEN** `costTracker.evaluate` runs
- **THEN** samples older than 5 minutes are pruned from the burn-rate calculation, the out-of-order call does not corrupt newer rolling samples or spinning/stalled state, and subsequent forward polls continue smoothly

### Requirement: Accurate Cursor IDE provider pricing note
`PROVIDER_PRICING_PER_MILLION["cursor-ide"]` SHALL preserve its default baseline USD rates while exposing a `note` (surfaced as `pricingNote` in `costSummary.byProvider`) that accurately describes the Cursor IDE default blended baseline estimate applied to reported context or transcript tokens when available, without claiming that token counts are unavailable.

#### Scenario: Cursor IDE pricingNote describes default baseline without claiming tokens are unavailable
- **GIVEN** a snapshot containing `cursor-ide` sessions or monthly `cursor-ide` token totals
- **WHEN** `costTracker.evaluate` builds `costSummary.byProvider`
- **THEN** the `cursor-ide` entry's `pricingNote` describes the default baseline estimate applied to reported tokens when available and does not claim token counts are unavailable
