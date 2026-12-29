# Spec Delta

## Purpose

Format large `#kpi-tokens` values compactly with exact locale-formatted integer hover `title` attributes, and turn `#kpi-monthly-usd` into an accessible trigger for a `textContent`-only per-provider Monthly USD breakdown popover with toggle, outside-click, and `Escape` dismissal.

## ADDED Requirements

### Requirement: Compact `#kpi-tokens` formatting with exact hover count
`factory/scripts/monitor-ui.ts` SHALL expose and apply a deterministic `formatCompactTokens(n)` helper that formats non-finite or `<= 0` values as `"0"`, values `< 1,000` as exact integer strings, `1,000..999,999` with a `K` suffix, `1,000,000..999,999,999` with an `M` suffix, and `>= 1,000,000,000` with a `B` suffix while cleanly promoting rounding rollovers (for example `999,500` to `"1.00M"` and `999,999,999` to `"1.00B"`). When rendering `#kpi-tokens`, the visible `textContent` SHALL show compact notation and the `title` attribute SHALL contain the exact locale-formatted integer count.

#### Scenario: Billion-scale and sub-billion KPI token counts render compactly with exact hover titles
- **GIVEN** a snapshot whose monthly or aggregate KPI token count is `1790000000` (and other snapshots spanning `< 1K`, `K`, `M`, and `999999999` rollover boundaries)
- **WHEN** `monitor-ui.ts` renders `#kpi-tokens`
- **THEN** `#kpi-tokens` displays `"1.79B"` (and `"1.00B"` for `999999999`, `"42.3M"` for `42300000`, `"850K"` for `850000`, `"999"` for `999`) and its `title` attribute holds the exact locale-formatted integer count such as `"1,790,000,000"`

### Requirement: Interactive Monthly USD provider breakdown popover
`#kpi-monthly-usd` SHALL act as an accessible toggle trigger (`aria-expanded`, `aria-controls="monthly-usd-popover"`) for `#monthly-usd-popover`, which SHALL be hidden by default and constructed strictly with `document.createElement` and `textContent` (zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`). When opened, `#monthly-usd-popover` SHALL display the month and aggregate USD total along with every entry from `costSummary.byProvider` (provider name, formatted monthly USD, compact token total with exact `title`, measured and unmeasured session counts, and `pricingNote`), or a clear plain-text empty-state line when `costSummary` is absent or `byProvider` is empty. Background snapshot refreshes while open SHALL update the popover content without closing it.

#### Scenario: Clicking `#kpi-monthly-usd` opens a textContent-only provider breakdown popover
- **GIVEN** a snapshot containing `costSummary.byProvider` entries (including entries with HTML-like hostile strings in `pricingNote`)
- **WHEN** the user clicks `#kpi-monthly-usd`
- **THEN** `#monthly-usd-popover` becomes visible, `#kpi-monthly-usd` sets `aria-expanded="true"`, and the popover displays the month, aggregate USD, and each provider's name, monthly USD, compact token total with exact `title`, measured vs unmeasured session counts, and inert plain-text `pricingNote`

#### Scenario: Empty or missing costSummary renders a plain-text empty state and updates on refresh
- **GIVEN** a snapshot with missing `costSummary` or empty `costSummary.byProvider`
- **WHEN** the user clicks `#kpi-monthly-usd` and a subsequent background refresh delivers populated `costSummary.byProvider`
- **THEN** the popover initially displays a plain-text empty-state message and smoothly refreshes to list the newly arrived provider entries while remaining open

### Requirement: Clean Monthly USD popover dismissal without side effects
An open `#monthly-usd-popover` SHALL dismiss cleanly (setting `hidden = true` and `aria-expanded="false"`) when the user clicks `#kpi-monthly-usd` again, clicks outside the popover and trigger, or presses `Escape`, without altering session filters, changing active tabs, or hijacking open modal dialogs (`#confirm-dialog` or `#guardrails-dialog`).

#### Scenario: Toggle click, outside click, and Escape close the popover without altering filters or active tab
- **GIVEN** an open `#monthly-usd-popover` with active session filters or a selected Mission Control tab
- **WHEN** the user clicks `#kpi-monthly-usd` again, clicks outside the popover, or presses `Escape`
- **THEN** `#monthly-usd-popover` hides, `aria-expanded` resets to `"false"`, clicking inside the popover keeps it open, open modal dialogs are never hijacked by `Escape`, and session filters plus active tabs remain unchanged
