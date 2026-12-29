# Design: Guardrails Modal Units and Live-Threshold Warning Preview

## Context

`renderGuardrailsDialog(cfg)` in `factory/scripts/monitor-ui.ts` constructs the Guardrails modal DOM using `el(...)` and `numberField(...)`, then posts updated settings to `POST /api/guardrails`. Live telemetry is stored on `state.snapshot` (`state.snapshot.costSummary.monthlyUsd` and `state.snapshot.sessions`), while real server-side evaluation lives in `evaluateGuardrails` inside `factory/scripts/monitor-guardrails.ts`.

## Decisions

### 1. Explicit Units and Helper Descriptions via `numberField`

Extend `numberField(labelText, className, value, opts)` (used exclusively by `renderGuardrailsDialog`) to accept `{ unit, helper }`:

- Wrap each numeric field in a `<div class="gr-field-group">` containing:
  - `<label class="field">` with the label `<span>` and an inline control container holding `<input type="number" class="<className>">` plus `<span class="tag mono gr-unit">` carrying the explicit unit (`minutes`, `USD/month`, `sessions`).
  - `<div class="activity gr-helper">` carrying a concise explanation:
    - `maxStalledMinutes` (`minutes`): alerts when an active session shows no progress for this many minutes (`1-1440`).
    - `monthlyUsdAlertThreshold` (`USD/month`): alerts when live monthly USD spend reaches this amount (`0` disables).
    - `maxActiveCap` (`sessions`): alerts when active sessions exceed this cap (`1-500`).
- Preserve all existing element classes (`gr-enabled`, `gr-max-stalled`, `gr-auto-stop`, `gr-usd-threshold`, `gr-max-active`, `gr-error`, `gr-cancel`, `gr-save`) and return `{ row, input }` so existing tests and `POST /api/guardrails` behavior remain completely unchanged.
- Reuse existing theme-variable CSS classes (`.field`, `.tag.mono`, `.activity`, `.notice`) with layout-only inline flex spacing and zero hardcoded colors so dark mode works cleanly without editing `STYLE`.

### 2. Live `textContent`-Only Threshold Preview Matching `evaluateGuardrails`

Add pure helpers `parseFiniteGuardrailNumber(raw)` and `computeGuardrailsPreview(enabled, rawUsd, rawCap, snapshot)` right alongside `renderGuardrailsDialog`:

- `parseFiniteGuardrailNumber(raw)` trims string input, rejects empty/whitespace strings (avoiding JavaScript's `Number("") === 0` pitfall), parses via `Number(...)`, and returns the number only if `isFinite(n)` is true; otherwise returns `null`.
- When `!enabled` or `!snapshot`, `computeGuardrailsPreview` returns `[]`.
- Live monthly USD spend is read from `snapshot.costSummary && typeof snapshot.costSummary.monthlyUsd === "number" && isFinite(snapshot.costSummary.monthlyUsd) ? snapshot.costSummary.monthlyUsd : null`.
  - Mirrors `evaluateGuardrails`: warns when `liveMonthlyUsd !== null && enteredUsd !== null && enteredUsd > 0 && liveMonthlyUsd >= enteredUsd`.
  - `0` disables the monthly USD alert and produces no warning.
- Live active session count is read from `Array.isArray(snapshot.sessions) ? snapshot.sessions.filter(function (s) { return s && s.status === "active"; }).length : null`.
  - Mirrors `evaluateGuardrails`: warns when `liveActive !== null && enteredCap !== null && enteredCap > 0 && liveActive > enteredCap`.
- Render `<div class="notice gr-preview-warning" role="status">` inside the dialog before `errNode`.
- `updatePreview()` sets `previewNode.textContent` and `previewNode.hidden` strictly via `textContent` (zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`).
- Wire `updatePreview` to both `input` and `change` listeners on `enabledF.input`, `usdF.input`, and `capF.input`, and invoke `updatePreview()` once immediately when `renderGuardrailsDialog` renders.
- Keep `Save` enabled at all times so the preview warning is purely advisory and never blocks saving.

## Risks / Trade-offs

- Preview uses the latest polled `state.snapshot`, which may lag real-time spend or active count by one poll interval; this is expected for client-side advisory previews and server-side evaluation in `monitor-guardrails.ts` remains the source of truth.
- Avoiding edits to `STYLE` relies on existing `.notice`, `.tag.mono`, `.activity`, and `.field` styles, ensuring zero CSS merge conflicts with parallel monitor UI changes.
