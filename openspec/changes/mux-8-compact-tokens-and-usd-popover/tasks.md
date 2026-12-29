## 1. Tests

- [x] 1.1 Add unit tests in `factory/scripts/monitor-ui.test.ts` for `formatCompactTokens(n)` covering non-finite/negative/zero inputs, `< 1K`, `K`, `M`, `B`, and boundary rollovers (`999_500` -> `1.00M`, `999_999_999` -> `1.00B`, `9_995` -> `10.0K`, `99_950` -> `100K`).
- [x] 1.2 Add DOM tests in `factory/scripts/monitor-ui.test.ts` proving `#kpi-tokens` renders compact notation (for both `monthlyTokens` and aggregate session tokens, including `1_790_000_000` -> `1.79B`) while setting the exact locale-formatted integer count on `title`.
- [x] 1.3 Add DOM tests in `factory/scripts/monitor-ui.test.ts` proving `#kpi-monthly-usd` toggles `#monthly-usd-popover` (hidden by default), renders month, total USD, every `costSummary.byProvider` entry (provider, monthly USD, compact + exact `title` tokens, measured/unmeasured counts, hostile `pricingNote` as inert plain text), displays empty state when absent/empty, refreshes smoothly on background polls while open, and dismisses cleanly on toggle click, outside click, and `Escape` without altering filters, active tabs, or open modals.

## 2. Implementation

- [x] 2.1 Implement and export `formatCompactTokens(n)` in `factory/scripts/monitor-ui.ts` (and mirror it in the embedded script) and update `#kpi-tokens` rendering in `renderView()` to show compact text and exact integer `title`.
- [x] 2.2 Convert `#kpi-monthly-usd` into an accessible toggle trigger, add `#monthly-usd-popover` markup and CSS, implement `textContent`-only popover rendering and live poll refresh, and wire toggle, outside-click, and modal-safe `Escape` dismissal in `factory/scripts/monitor-ui.ts`.
- [x] 2.3 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` inside `factory/` and mark all tasks complete.
