# Design: Compact Token Formatting and Monthly USD Provider Breakdown Popover

## Context

`factory/scripts/monitor-ui.ts` renders the Mission Control telemetry rail (`section.telemetry`), including `#kpi-tokens` and `#kpi-monthly-usd`. Snapshots from `/api/sessions` already carry `monthlyTokens` (optional) and `costSummary` (`CostSummary` from `factory/scripts/monitor-cost.ts`, containing `month`, `monthlyUsd`, and `byProvider: ProviderCostBreakdown[]`).

## Decisions

### 1. Deterministic `formatCompactTokens(n)` Helper

Export `formatCompactTokens(n: number): string` from `factory/scripts/monitor-ui.ts` and include the identical logic in the embedded dashboard script:

- Non-finite or `<= 0` inputs return `"0"`.
- Round positive inputs to the nearest integer (`v = Math.round(n)`). If `v < 1000`, return `String(v)`.
- Use three magnitude tiers: `K` (`1e3`), `M` (`1e6`), `B` (`1e9`).
- Format with 3 significant digits (`< 10` -> 2 decimals, `< 100` -> 1 decimal, `>= 100` -> 0 decimals) with carry/rollover handling:
  - If 2-decimal rounding reaches `10`, switch to 1 decimal (`10.0K`, never `10.00K`).
  - If 1-decimal rounding reaches `100`, switch to 0 decimals (`100K`, never `100.0K`).
  - If 0-decimal rounding reaches `1000` and a higher tier exists (`K -> M`, `M -> B`), promote to the next tier and reformat (`999,500` -> `1.00M`, `999,999,999` -> `1.00B`, never `1000K` or `1000.0M`).
- Examples: `0` -> `"0"`, `999` -> `"999"`, `12_300` -> `"12.3K"`, `850_000` -> `"850K"`, `42_300_000` -> `"42.3M"`, `999_999_999` -> `"1.00B"`, `1_790_000_000` -> `"1.79B"`.

### 2. `#kpi-tokens` Rendering and Exact Hover `title`

In `renderView()`:

- When `state.snapshot.monthlyTokens` is present, format the provider-scoped or aggregate monthly total with `formatCompactTokens(scopedMonthly)` into `#kpi-tokens` `textContent`, and set `title` (both `.title` and `setAttribute("title", ...)`) to start with the exact locale-formatted integer (`formatExactTokens(scopedMonthly) + " tokens"`) followed by the month label and provider breakdown.
- When `monthlyTokens` is absent, format aggregate `sessionTokens` with `formatCompactTokens(sessionTokens)` into `#kpi-tokens` `textContent`, and set `title` (both `.title` and `setAttribute("title", ...)`) to `formatExactTokens(sessionTokens) + " tokens"`.

### 3. `#kpi-monthly-usd` Trigger and `#monthly-usd-popover` Structure

- Change `#kpi-monthly-usd` to a `<button type="button" class="value usd-val usd-trigger" id="kpi-monthly-usd" aria-haspopup="dialog" aria-expanded="false" aria-controls="monthly-usd-popover">` inside `.kpi.kpi-usd` (`position: relative`), keeping its visible `textContent` strictly `formatUsd(monthlyUsd)` and preserving its `title` provider summary so existing consumers and tests stay intact.
- Change `.telemetry` `overflow` from `hidden` to `visible` so the anchored `#monthly-usd-popover` (`position: absolute`) is never clipped.
- Add `<div class="usd-popover" id="monthly-usd-popover" role="dialog" aria-label="Monthly USD breakdown by provider" hidden></div>` inside `.kpi.kpi-usd`, and explicitly set `hidden = true` during script boot so lightweight DOM test harnesses start with it closed.
- Render popover contents strictly via `document.createElement` and `textContent`:
  - Header showing `"Monthly USD breakdown"` with `costSummary.month` (when present) and total `formatUsd(costSummary.monthlyUsd)`.
  - For each entry in `costSummary.byProvider`: provider name, formatted `monthlyUsd`, compact token total with exact integer `title` attribute, `"{measuredSessions} measured · {unmeasuredSessions} unmeasured"`, and `pricingNote`.
  - When `costSummary` is absent or `byProvider` is empty: plain-text empty-state line (`"No monthly provider cost data recorded yet."`).
- When a background refresh arrives while `state.usdPopoverOpen` is `true`, `renderView()` re-renders `#monthly-usd-popover` in place without closing it.

### 4. Dismissal Paths and Modal Coexistence

- **Toggle click:** Clicking `#kpi-monthly-usd` toggles `state.usdPopoverOpen`, updating `popover.hidden` and `aria-expanded`.
- **Outside click:** A `document` `click` listener closes the popover when `state.usdPopoverOpen` is `true` and `e.target` is outside both `#kpi-monthly-usd` and `#monthly-usd-popover` (using a `nodeContains` helper supporting both native `Node.contains` and lightweight `FakeNode.children` trees).
- **Escape key:** In `onKeyDown`, when no modal dialog (`#confirm-dialog` or `#guardrails-dialog`) is open and `e.key === "Escape"` while `state.usdPopoverOpen` is `true`, close the popover, call `e.preventDefault()`, restore focus to `#kpi-monthly-usd` when available, and return early without altering filters, active tabs, or keyboard triage state.

## Risks / Trade-offs

- Switching `.telemetry` to `overflow: visible` avoids clipping the anchored popover; `.kpi` items use transparent backgrounds on the `.telemetry` surface so rounded corners remain clean.
- Strictly forbidding `innerHTML`, `outerHTML`, `insertAdjacentHTML`, and `document.write` guarantees hostile `pricingNote` or `provider` strings render inertly as text.
