# Proposal: Guardrails Modal Units and Live-Threshold Warning Preview

## Why

The Guardrails configuration modal (`renderGuardrailsDialog` in `factory/scripts/monitor-ui.ts`) renders bare numeric inputs for `maxStalledMinutes`, `monthlyUsdAlertThreshold`, and `maxActiveCap` without explicit unit labels or concise helper descriptions. In addition, operators can enter and save a monthly USD threshold or active session cap lower than the monitor's current live monthly spend or current active session count without any immediate feedback that the guardrail will fire on the next evaluation.

## What Changes

- Enhance `numberField` and `renderGuardrailsDialog` in `factory/scripts/monitor-ui.ts` to render explicit unit labels (`minutes`, `USD/month`, `sessions`) and concise helper descriptions beside `maxStalledMinutes`, `monthlyUsdAlertThreshold`, and `maxActiveCap`, while preserving all existing input classes (`gr-enabled`, `gr-max-stalled`, `gr-auto-stop`, `gr-usd-threshold`, `gr-max-active`, `gr-error`, `gr-cancel`, `gr-save`) and existing `POST /api/guardrails` validation and error reporting.
- Add a `textContent`-only live preview warning (`.gr-preview-warning`, `role="status"`) inside the Guardrails modal that compares entered `monthlyUsdAlertThreshold` and `maxActiveCap` against the latest `state.snapshot` live monthly USD spend (`costSummary.monthlyUsd`) and live active session count (`sessions` with `status === "active"`) whenever guardrails are enabled.
- Update the live preview immediately on modal open and on every `input` / `change` event on `gr-enabled`, `gr-usd-threshold`, and `gr-max-active`, clearing immediately when thresholds are raised above current live values, set to `0`/empty/non-numeric, or when guardrails are disabled — without blocking Save or submitting the form.
- Reuse existing CSS variable-based classes (`.field`, `.tag.mono`, `.activity`, `.notice`) without modifying `STYLE` or hardcoding light hex colors.

## Capabilities

### New Capabilities

- `monitor-guardrails-modal`: Explicit units, helper descriptions, and non-blocking `textContent`-only live-threshold preview warnings inside the Agent Session Monitor Guardrails configuration modal.

### Modified Capabilities

- None.

## Impact

- Scoped strictly to `numberField`, `renderGuardrailsDialog`, and a local preview helper in `factory/scripts/monitor-ui.ts`, plus Guardrails modal tests in `factory/scripts/monitor-ui.test.ts`.
- Does not modify `factory/scripts/monitor-guardrails.ts`, `STYLE`, `<header>`, `renderDigest`, or any menu-bar companion.

## Out of Scope

- Changes to guardrail evaluation rules, cooldowns, or auto-stop enforcement logic in `factory/scripts/monitor-guardrails.ts`.
- New guardrail threshold types beyond `maxStalledMinutes`, `monthlyUsdAlertThreshold`, and `maxActiveCap`.
- Guardrail configuration controls in the menu-bar companions.
