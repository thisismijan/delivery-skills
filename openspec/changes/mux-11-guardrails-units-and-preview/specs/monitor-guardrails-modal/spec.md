# Spec Delta

## Purpose

Enhance the Agent Session Monitor Guardrails configuration modal (`renderGuardrailsDialog` in `factory/scripts/monitor-ui.ts`) with explicit numeric field units, concise helper descriptions, and a non-blocking `textContent`-only live threshold preview warning evaluated against the latest snapshot.

## ADDED Requirements

### Requirement: Guardrails numeric fields display explicit units and concise helper descriptions
When `renderGuardrailsDialog` renders the Guardrails configuration modal in `factory/scripts/monitor-ui.ts`, each numeric field SHALL display its explicit unit label and a concise helper description alongside the existing input element while preserving all existing input classes (`gr-enabled`, `gr-max-stalled`, `gr-auto-stop`, `gr-usd-threshold`, `gr-max-active`, `gr-error`, `gr-cancel`, `gr-save`) and `POST /api/guardrails` behavior:
- `maxStalledMinutes` SHALL display the unit `minutes` and helper text explaining stalled-session alerting.
- `monthlyUsdAlertThreshold` SHALL display the unit `USD/month` and helper text explaining monthly USD spend alerting and that `0` disables it.
- `maxActiveCap` SHALL display the unit `sessions` and helper text explaining active-session cap alerting.

#### Scenario: Opening the Guardrails modal shows explicit units and helper descriptions
- **GIVEN** a user opens the Guardrails configuration modal
- **WHEN** `renderGuardrailsDialog` renders the form
- **THEN** the `maxStalledMinutes`, `monthlyUsdAlertThreshold`, and `maxActiveCap` fields display explicit `minutes`, `USD/month`, and `sessions` unit labels alongside concise helper descriptions, and all existing input classes and config values remain intact

### Requirement: Guardrails modal displays a live textContent-only threshold preview warning
Inside `renderGuardrailsDialog`, the modal SHALL compute and display a dedicated `textContent`-only preview warning element (`.gr-preview-warning`, `role="status"`) matching `evaluateGuardrails` semantics against `state.snapshot`:
- When guardrails are enabled (`gr-enabled` checked) and `state.snapshot` provides a finite `costSummary.monthlyUsd`, entering a finite `monthlyUsdAlertThreshold > 0` with `liveMonthlyUsd >= enteredUsd` SHALL immediately display a preview warning naming the threshold and live monthly spend.
- When guardrails are enabled (`gr-enabled` checked) and `state.snapshot` provides `sessions`, entering a finite `maxActiveCap > 0` with `liveActiveCount > enteredCap` SHALL immediately display a preview warning naming the cap and live active session count.
- The preview SHALL update immediately on modal open and on `input` and `change` events for `gr-enabled`, `gr-usd-threshold`, and `gr-max-active`.
- The preview SHALL clear and hide immediately without submitting the form when thresholds are raised above current live values, when guardrails are disabled, when values are `0`, empty, or non-numeric, or when `state.snapshot` lacks live values, without emitting `NaN` or throwing errors.
- The preview warning SHALL be non-blocking: `Save` SHALL remain enabled and submit `POST /api/guardrails` normally even while a preview warning is visible.
- All DOM updates SHALL use `textContent` only, with zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.

#### Scenario: Thresholds below current live spend or active sessions trigger an immediate live preview warning
- **GIVEN** a current snapshot with live monthly spend of `$40.00` and `5` active sessions
- **WHEN** the user opens the Guardrails modal with guardrails enabled and enters a `monthlyUsdAlertThreshold` below `$40.00` (or equal to `$40.00`) or a `maxActiveCap` below `5`
- **THEN** the modal immediately displays `.gr-preview-warning` via `textContent` stating that the entered threshold(s) would trigger immediately against the current live values (`$40.00` / `5` active sessions), without submitting the form

#### Scenario: Raising thresholds or disabling guardrails clears the live preview warning immediately
- **GIVEN** a visible live preview warning in the Guardrails modal
- **WHEN** the user raises `monthlyUsdAlertThreshold` above `$40.00` and `maxActiveCap` to `5` or above, OR unchecks `gr-enabled`
- **THEN** `.gr-preview-warning` clears and becomes hidden immediately without submitting the form

#### Scenario: Edge inputs and Save while warning is visible behave safely
- **GIVEN** a Guardrails modal with live snapshot data or missing snapshot data
- **WHEN** the user enters `0`, empty string, or non-numeric text into threshold inputs, or clicks `Save` while a preview warning is visible
- **THEN** `0`, empty, non-numeric, and missing-snapshot states never produce `NaN` or errors and do not show false warnings, and clicking `Save` while a warning is visible submits `POST /api/guardrails` normally
