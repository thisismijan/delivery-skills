# Proposal

## Why

Worker briefs can still carry pasted log bodies, and the conductor can
redispatch work that rediscovers friction already recorded in the resume
packet or accepted Lessons. Pointer-only briefs and a query-before-brief
step cut context cost without weakening gates.

## What Changes

- Extend the fan-out brief template with a ruled-out field and a
  pointer-only CONTEXT rule (paths and URLs, not pasted log bodies).
- Add a deterministic brief lint in `factory/scripts/` that fails closed when
  a brief pastes log bodies or omits ruled-out, goal, scope, or pointer
  CONTEXT.
- Require the conductor to read the resume packet and accepted Lessons
  before dispatching a worker (query-before-brief). Workers with
  `DELIVERY_WORKER_JOURNAL` still never read the shared ledger.
- Add workflow-contract and trajectory coverage that proves lint and
  read-before-dispatch ordering.

## Capabilities

### New Capabilities

- `pointer-brief-lint`: deterministic validation that worker briefs use
  ruled-out, goal, scope, and pointer-only CONTEXT, and are not emitted when
  they fail.
- `query-before-brief`: conductor-only pre-dispatch read of the resume packet
  and accepted Lessons, with contract or trajectory proof of order.

### Modified Capabilities

- (none at requirement level beyond the new capabilities; orchestration and
  fan-out brief wording gain call sites covered by the new specs)

## Impact

- `skills/delivery/reference/fan-out-brief.md`
- `skills/delivery/reference/orchestration.md`
- `skills/delivery/SKILL.md` and/or `workflows/auto.md` for the pre-dispatch
  read
- New `factory/scripts/` brief lint plus unit and workflow-contract tests
- Trajectory fixtures may gain a read-before-dispatch sequence
