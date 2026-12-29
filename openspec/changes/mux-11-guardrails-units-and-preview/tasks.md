## 1. Tests

- [x] 1.1 Add DOM tests in `factory/scripts/monitor-ui.test.ts` verifying that `renderGuardrailsDialog` displays explicit `minutes`, `USD/month`, and `sessions` units alongside concise helper descriptions for `maxStalledMinutes`, `monthlyUsdAlertThreshold`, and `maxActiveCap` while preserving all existing input classes.
- [x] 1.2 Add DOM tests in `factory/scripts/monitor-ui.test.ts` verifying the live `textContent`-only preview warning appears immediately when `monthlyUsdAlertThreshold` is entered below/at live `$40.00` spend, when `maxActiveCap` is entered below live `5` active sessions, and when both trigger simultaneously with guardrails enabled.
- [x] 1.3 Add DOM tests in `factory/scripts/monitor-ui.test.ts` verifying the preview warning clears immediately without submitting the form when thresholds are raised above current live values or when `gr-enabled` is unchecked, handles `0`, empty, non-numeric inputs, and missing snapshots without `NaN` or errors, and keeps Save functional (`POST /api/guardrails`) while a preview warning is visible.

## 2. Implementation

- [x] 2.1 Enhance `numberField` in `factory/scripts/monitor-ui.ts` to render explicit unit badges (`minutes`, `USD/month`, `sessions`) and concise helper text using existing CSS classes and `textContent`-only DOM construction.
- [x] 2.2 Add `parseFiniteGuardrailNumber`, `computeGuardrailsPreview`, and live preview wiring (`gr-preview-warning`, `role="status"`) inside `renderGuardrailsDialog` in `factory/scripts/monitor-ui.ts`, updating on modal open and on `input`/`change` events for `gr-enabled`, `gr-usd-threshold`, and `gr-max-active` without blocking Save.
- [x] 2.3 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` in `factory/` and mark all tasks complete.
