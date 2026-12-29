# Proposal: Compact Token Formatting and Monthly USD Provider Breakdown Popover

## Why

The monitor KPI strip in `factory/scripts/monitor-ui.ts` currently renders `#kpi-tokens` with full comma-separated integers via `toLocaleString`, producing long strings such as `1,790,123,456` that crowd the telemetry rail. Meanwhile, `#kpi-monthly-usd` displays only a single aggregate dollar figure even though `/api/sessions` already supplies per-provider spend, token volume, measured/unmeasured session counts, and pricing notes in `costSummary.byProvider`.

## What Changes

- Add a deterministic `formatCompactTokens(n)` helper in `factory/scripts/monitor-ui.ts` that formats token counts compactly (`< 1,000` as exact integers, `K` for thousands, `M` for millions, `B` for billions) with clean boundary rollover (so `999,999,999` promotes to `1.00B` rather than `1000.0M`) and safe clamping for negative or non-finite values.
- Render `#kpi-tokens` visible text with `formatCompactTokens(...)` and set its `title` attribute to include the exact locale-formatted integer token count for both monthly-scoped and aggregate session token counts.
- Turn `#kpi-monthly-usd` into an accessible interactive button trigger (`aria-haspopup="dialog"`, `aria-expanded`, `aria-controls="monthly-usd-popover"`) that toggles a `textContent`-only breakdown popover (`#monthly-usd-popover`, hidden by default).
- Populate `#monthly-usd-popover` strictly via `document.createElement` and `textContent` with the month label, aggregate monthly USD total, every `costSummary.byProvider` entry (provider name, formatted monthly USD, compact token total with exact integer `title`, measured vs unmeasured session counts, and `pricingNote`), or a plain-text empty-state line when no provider cost data exists, refreshing smoothly on background polls while open.
- Dismiss `#monthly-usd-popover` cleanly when the user clicks `#kpi-monthly-usd` again, clicks outside the popover and trigger, or presses `Escape`, without altering session filters, changing active tabs, or hijacking open modal dialogs.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Format `#kpi-tokens` compactly with exact hover `title` counts and expose an accessible, `textContent`-only Monthly USD provider breakdown popover toggled from `#kpi-monthly-usd`.

## Impact

- Scoped strictly to `factory/scripts/monitor-ui.ts` (compact token helper, `#kpi-tokens` rendering, `#kpi-monthly-usd` trigger, `#monthly-usd-popover` markup/CSS/rendering/dismissal) and `factory/scripts/monitor-ui.test.ts`.
- Preserves existing `#kpi-monthly-usd` visible text (`$42.50`) and `title` summary compatibility and introduces zero HTML-injecting APIs.

## Out of Scope

- Changes to provider USD rate tables, burn-rate smoothing, or `cursor-ide` `pricingNote` text in `factory/scripts/monitor-cost.ts`.
- Historical multi-month spend charts, CSV export, or billing invoice synchronization.
- Changes to menu-bar companion token formatting in `factory/scripts/monitor-menubar.ts`.
