# Tasks

## 1. Config knobs

- [x] 1.1 Extend `factory/scripts/config.ts` with `budgetMode` (`off` | `report` | `enforce`, default `report`), `budgetLimit`, `budgetUnit`, and `budgetSoftFraction` (default `0.5`), reading `BUDGET_*` env vars, and verify `config.test.ts` covers defaults, unknown mode/unit refusal, and `enforce` without a positive limit failing closed
- [x] 1.2 Point any operator-facing config or help text at the new knobs and verify the wording matches the exported defaults the same way other config pointers are tested

## 2. Spend accumulator

- [x] 2.1 Add the spend record schema and durable writer helper (`factory/scripts/run-spend.ts` or equivalent) under the run state root, generation-checked like the ledger, and verify unit tests cover create, append, stale-generation conflict, and field presence (`limit`, `unit`, `softFraction`, `spent`, `source`, `dispatchesByTier`, `checkpoints`, `approvedCeiling`)
- [x] 2.2 Implement source precedence (host cost → host tokens with optional operator price table → dispatch-estimate) and verify tests assert labelled `source` values and that a dispatch-estimate path never presents a host-billed dollar total
- [x] 2.3 Wire always-on usage capture for stage workers and worktree dispatches when mode is `report` or `enforce`, reusing `capture-usage.ts`, and verify contract/unit tests show capture runs with `routingProfiling` `off` and does not start the profile controller

## 3. Adapter usage capability

- [x] 3.1 Add the optional usage capability to `factory/scripts/adapter-contract.ts` and the cursor / claude-code manifests (`available: false` until implemented), and verify `adapter-contract.test.ts` accepts the new id and still refuses unknown ids
- [x] 3.2 Add the core read path through the runtime manifest (no host names in generic code) and verify that an unavailable capability falls back to dispatch-estimate with the labelled source

## 4. Checkpoint gate and ledger status

- [x] 4.1 Implement soft-once and hard-ceiling checks plus pre-fan-out batch estimate in the spend helper, and verify unit tests cover soft pause once per ceiling, hard pause always, report/off modes that never pause, and pause-before-dispatch when a batch would cross the ceiling
- [x] 4.2 Add `[paused: budget]` to `delivery-ledger.md`, the auto next-step table, and `next-action.ts`, and verify delivery-specs / next-action tests accept the tag, resume after Approval, and do not apply never-retry
- [x] 4.3 Update conductor / auto wording to call the checkpoint before the next stage or worktree batch, emit the decision brief (choose phase) with labelled spend, and end the turn per async-answers; verify `workflow-contracts.test.ts` names the budget checkpoint, `[paused: budget]`, pause-not-stop, pre-fan-out check, auto hard ceiling, and decision-brief + async-answers path
- [x] 4.4 Implement Approval handling that raises `approvedCeiling` or confirms continuation, and verify tests show resume from the ledger and re-arm soft pause only when the ceiling rises

## 5. Dry-run estimate

- [x] 5.1 Add the plan/dry-run estimate from a frozen run contract × level fan-out, printing expected worker count and a labelled spend range before any dispatch, and verify tests cover the range labelling (dispatch estimate vs priced tokens) and that the estimate path dispatches no workers

## 6. Integration guard

- [x] 6.1 Run the focused suites touched above (`config`, spend helper, adapter-contract, next-action / delivery-specs, workflow-contracts) and fix any wording or coverage gaps they report so the change's scenarios hold together
