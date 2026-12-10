# Proposal

## Why

Stage skills (`draft`, `execute`, `address-comments`, and `groom`) repeat the same entry preflight instructions (constitution verification, optional run-contract check, mutation boundary gate, and work-item provider check) and the same two-command scripted-skip plus scorecard refresh block in prose. Repeating these blocks spends tokens on every stage load, invites drift across skills, and makes it easy for a skipped worker to leave the avoided-worker scorecard stale when `routingProfiling` is `off`.

## What Changes

- Add `factory/scripts/stage-preflight.ts`, a deterministic stage-entry preflight command that composes `sdlc-constitution.ts`, `stage-gating.ts`, and `work-item-config.ts` to enforce constitution verification, run-contract validation when a contract is present, stage mutation gating, and work-item provider verification for work-item stages, failing closed on any error.
- Extend `factory/scripts/record-skip.ts` so `record-skip.ts persist <routing-root> <run-id> <skips.json>` saves the skip batch and refreshes the run's avoided-worker scorecard (`scorecard.json` and `scorecard.md`) via `factory/scripts/routing-scorecard.ts` in the same call, regardless of `ROUTING_PROFILING`, without estimating tokens saved.
- Update `skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/execute/reference/scripted-edit.md`, `skills/address-comments/SKILL.md`, `skills/address-comments/reference/empty-scope.md`, `skills/address-comments/reference/mechanical-edit-unit.md`, `skills/address-comments/reference/suggestion-apply.md`, `skills/groom/SKILL.md`, `skills/code-review-max/reference/no-lenses.md`, `skills/delivery/workflows/release-readiness.md`, and `factory/reference/model-evaluation.md` to use `stage-preflight.ts` and the single-call `record-skip.ts persist` command.
- Update `docs/reference.md`, `factory/CONVENTIONS.md`, contract tests (`factory/scripts/workflow-contracts.test.ts`, `factory/scripts/first-pass-readiness.test.ts`), unit tests (`factory/scripts/stage-preflight.test.ts`, `factory/scripts/record-skip.test.ts`), and lower the affected skill ceilings in `factory/skill-size-ceilings.json`.

## Capabilities

### New Capabilities

### Modified Capabilities

- `stage-gating`: add a unified fail-closed `stage-preflight.ts` command that enforces constitution, optional run contract, mutation boundary, and work-item configuration at stage entry.
- `cost-efficient-routing`: require `record-skip.ts persist` to persist scripted skips and refresh the avoided-worker scorecard in one call when `routingProfiling` is `off`, without estimating tokens saved.

## Impact

- New files: `factory/scripts/stage-preflight.ts` (new), `factory/scripts/stage-preflight.test.ts` (new).
- Modified scripts and tests: `factory/scripts/record-skip.ts`, `factory/scripts/record-skip.test.ts`, `factory/scripts/routing-scorecard.ts`, `factory/scripts/workflow-contracts.test.ts`, `factory/scripts/first-pass-readiness.test.ts`.
- Modified skills, references, docs, and ceilings: `skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/execute/reference/scripted-edit.md`, `skills/address-comments/SKILL.md`, `skills/address-comments/reference/empty-scope.md`, `skills/address-comments/reference/mechanical-edit-unit.md`, `skills/address-comments/reference/suggestion-apply.md`, `skills/groom/SKILL.md`, `skills/code-review-max/reference/no-lenses.md`, `skills/delivery/workflows/release-readiness.md`, `factory/reference/model-evaluation.md`, `docs/reference.md`, `factory/CONVENTIONS.md`, `factory/skill-size-ceilings.json`.
- Out of scope: replacing `factory/scripts/conductor-bootstrap.ts`, defaulting provider repository/manifest arguments (LOCAL-4), or changing stage write permissions.
