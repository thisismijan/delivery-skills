# Proposal

## Why

Failed or expensive worker journals are reviewed late, so improve intake gets
friction signal slowly. After a papercut or failed-worker relay, the operator
is best placed to name an environment fix, without auto-installing a skill.

## What Changes

- Sample failed or expensive worker journals mid-run into papercuts or Lessons
  seeds (never install the live skill).
- After a papercut or failed-worker relay, ask once what would have made that
  easier; answers are environment fixes only (constrained interfaces, data
  sources, causes not workarounds). Do not use the heavy decision brief.
- Optionally offer, in one sentence, a recurring job when a stage task plainly
  repeats and the harness permits it.
- Workflow-contract coverage for the above.

## Capabilities

### New Capabilities

- `sampled-failure-retros`: mid-run sampling of failed or expensive worker
  journals into papercuts or Lessons seeds without skill install.
- `after-friction-ask`: one-shot environment question after papercut or
  failed-worker relay, plus an optional harness-permitting recurring-job offer.

### Modified Capabilities

- `papercut-reporting`: call sites gain the after-friction ask (no tracker
  create).
- `retro-cost-review`: may consume sampled seeds without inventing tokens.

## Impact

- `skills/delivery/workflows/auto.md` and stage papercut blocks
- New or extended `factory/scripts/` sampler helper plus tests
- Workflow-contract assertions
