# Proposal: Rolling-Window Burn-Rate Smoothing and Accurate Provider Pricing Notes

## Why

`createCostTracker` in `factory/scripts/monitor-cost.ts` currently computes live `tokensPerMinute` from the single token delta between consecutive polls (and falls back to `totalTokens / durationSeconds` on the first poll). When a provider flushes a batch of tokens within a sub-second or few-second poll interval, `tokensPerMinute` spikes to unrealistic figures (e.g., `1.2M tok/min`). In addition, `idle` and `finished` sessions still emit numeric burn rates on token deltas, and `PROVIDER_PRICING_PER_MILLION["cursor-ide"].note` claims token counts are unavailable even though the monitor reads IDE context and monthly token totals when available.

## What Changes

- Maintain a bounded rolling sample history (`{ atMs, totalTokens }`) per session inside `createCostTracker`, pruning samples older than a 5-minute rolling window and handling out-of-order (`dtMs < 0`) calls without mutating newer tracker state.
- Require at least `minBurnRateWindowMs` (default `30_000` ms) elapsed between the oldest retained sample in the window and the latest sample before emitting a numeric `tokensPerMinute`; emit `null` when the span is under `30_000` ms.
- Always emit `tokensPerMinute: null` for sessions whose `status` is `"idle"` or `"finished"` (even when a token delta arrives on that poll) and exclude inactive sessions from `costSummary.activeTokensPerMinute`.
- Update `PROVIDER_PRICING_PER_MILLION["cursor-ide"].note` so `costSummary.byProvider` accurately describes the default blended baseline applied to reported context or transcript tokens when available, without claiming token counts are unavailable.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Smooth live `tokensPerMinute` across a rolling >=30s window, suppress burn rates on inactive sessions, and report an accurate `cursor-ide` pricing baseline note.

## Impact

- Scoped strictly to `factory/scripts/monitor-cost.ts` and `factory/scripts/monitor-cost.test.ts`.
- Preserves existing spinning and stalled guardrail thresholds, out-of-order safety, and per-million USD rate numbers in `PROVIDER_PRICING_PER_MILLION`.

## Out of Scope

- Per-million USD rate value changes in `PROVIDER_PRICING_PER_MILLION`.
- Dashboard UI or popover changes in `monitor-ui.ts` or server routing changes in `monitor-server.ts`.
- Guardrail threshold, cooldown, or auto-stop rules in `monitor-guardrails.ts`.
