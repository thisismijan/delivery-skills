## 1. Tests

- [x] 1.1 Add DOM tests in `factory/scripts/monitor-ui.test.ts` verifying Digest summary deduplication when both `data.summary` and `data.costTrends` report measured/unmeasured run counts, preservation of non-redundant summary lines, retention of `data.summary` measured-runs lines when `data.costTrends` is absent, and deduplication of repeated identical summary lines.
- [x] 1.2 Add DOM tests in `factory/scripts/monitor-ui.test.ts` verifying the dedicated `Stage hotspots` section renders stage name, dispatch count, review-round count, failure count, and stop count strictly via `textContent` (including hostile stage names and defensive handling of missing/non-numeric fields), preserves papercut clusters and recorded spend summaries, and displays an explicit empty-state message without runtime errors when `stageHotspots` is empty or omitted.

## 2. Implementation

- [x] 2.1 Update `renderDigest` (and add local `isRedundantMeasuredRunsLine` and `safeDigestCount` helpers) in `factory/scripts/monitor-ui.ts` to deduplicate measured/unmeasured run summary lines and render the `<section class="digest-card stage-hotspots-card">` `Stage hotspots` section with explicit empty-state handling using strictly `textContent`.
- [x] 2.2 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` in `factory/` and mark all tasks complete.
