## MODIFIED Requirements

### Requirement: Skip recording does not depend on diagnostic profiling

`factory/scripts/record-skip.ts` SHALL expose `persistSkipWithScorecard` and a combined CLI command `scripts/record-skip.ts persist <routing-root> <run-id> <skips.json>` that saves the validated skip batch and refreshes `<routing-root>/<run-id>/scorecard.json` and `<routing-root>/<run-id>/scorecard.md` via `factory/scripts/routing-scorecard.ts` in the same call. Both skip persistence and scorecard refresh SHALL run when `routingProfiling` is `off`, SHALL include existing routing observations for that run when present, and SHALL state that token savings are not estimated without inventing token or cost figures. Invalid input, unknown workers, hostile path segments, or duplicate skip ids SHALL fail closed before writing any scorecard file. Turning profiling `always` SHALL NOT change which workers are skipped. Stage skills and references that record scripted skips SHALL invoke `record-skip.ts persist` as a single command.

#### Scenario: Profiling off persists skips and refreshes the scorecard in one call

- **GIVEN** `ROUTING_PROFILING` is `off` or unset and a run has no routing observations
- **WHEN** `record-skip.ts persist <routing-root> <run-id> <skips.json>` runs
- **THEN** the skip record is persisted under `<routing-root>/<run-id>/skips/`
- **AND** `<routing-root>/<run-id>/scorecard.json` and `<routing-root>/<run-id>/scorecard.md` are written in the same call with the avoided-worker count and `Token savings are not estimated.`
- **AND** stdout prints JSON containing both `paths` and `scorecard`

#### Scenario: Combined skip command preserves existing routing observations in the scorecard

- **GIVEN** `<routing-root>/<run-id>/` already holds a persisted routing observation
- **WHEN** `record-skip.ts persist <routing-root> <run-id> <skips.json>` runs
- **THEN** the refreshed scorecard counts both the existing observation's measured usage and the newly recorded skipped worker
- **AND** the scorecard files are not treated as routing observations by `loadObservations`

#### Scenario: Invalid or duplicate skip input fails closed without updating the scorecard

- **WHEN** `record-skip.ts persist` receives an unknown worker, a hostile skip id or run id, or a duplicate skip id for the same run
- **THEN** it exits non-zero
- **AND** it does not write or overwrite the scorecard for that failed call

#### Scenario: Stage skills record scripted skips with the combined command

- **WHEN** the pack contract suite checks stage skills, references, and operator docs
- **THEN** `skills/draft/SKILL.md`, `skills/execute/reference/scripted-edit.md`, `skills/address-comments/SKILL.md` (with its skip references), `skills/groom/SKILL.md`, `skills/code-review-max/reference/no-lenses.md`, `skills/delivery/workflows/release-readiness.md`, `factory/reference/model-evaluation.md`, `docs/reference.md`, and `factory/CONVENTIONS.md` document or invoke `record-skip.ts` persist as the combined skip-and-scorecard step without estimating tokens saved
