## 1. Tests

- [x] 1.1 Prove active sessions emit `tokensPerMinute: null` when samples span `< 30s` (including sub-second/short burst spikes) and emit the smoothed rolling rate once span `>= 30s` across a 5-minute pruned window (and handle negative deltas and out-of-order calls safely).
- [x] 1.2 Prove `"idle"` and `"finished"` sessions always emit `tokensPerMinute: null` even with newly observed token deltas and contribute `0` to `costSummary.activeTokensPerMinute`.
- [x] 1.3 Prove `costSummary.byProvider` for `cursor-ide` (both session fallback and `monthlyTokens` paths) reports an accurate default baseline `pricingNote` without claiming token counts are unavailable, while keeping USD rates unchanged.

## 2. Implementation

- [x] 2.1 Implement bounded rolling sample window (`minBurnRateWindowMs` default `30_000` ms, 5-minute retention window, out-of-order safety) and inactive-session suppression in `createCostTracker` inside `factory/scripts/monitor-cost.ts`.
- [x] 2.2 Update `PROVIDER_PRICING_PER_MILLION["cursor-ide"].note` in `factory/scripts/monitor-cost.ts`.
- [x] 2.3 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-cost.test.ts scripts/monitor-guardrails.test.ts scripts/monitor-server.test.ts`.
