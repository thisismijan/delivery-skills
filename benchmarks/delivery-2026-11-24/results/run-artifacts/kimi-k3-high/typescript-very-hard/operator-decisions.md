# Operator decisions — /draft LOCAL-1 (benchmark, no human operator)

Each entry records a question the skill would put to a human operator and the
answer given under the benchmark host adaptation: decide as a careful operator
would from the ticket alone, take the skill's recommended or default option,
never widen scope.

## Decision 1: test seam approval (draft step 5a)

**Question:** The draft skill requires explicit operator approval of the
derived test seams before any OpenSpec artifact is authored. Do you approve
these seams?

**Seams presented:**

1. `Board` public API (`src/board.ts`): the new `addBlocker`, `removeBlocker`,
   `blockersOf`, `unfinishedBlockers`, `dependentsOf`, `nextActionable`
   methods, and the changed `moveTask`/`deleteTask` behavior, exercised
   through the existing `makeBoard` test helper (`test/helpers.ts`).
   Catches: blocker management and ordering, `NotFoundError` cases, cycle
   refusal with the `cycle` path, the done-column `BlockedTaskError` guard and
   its ordering before the WIP check, allowed moves, delete-cascade, the
   ready-then-priority-then-number work order, and the two new events via
   `board.events`. Misses: the serialized document shape.
2. Persistence module public API (`src/persistence.ts`): `SCHEMA_VERSION`,
   `toDocument`, `serializeBoard`, `parseBoard`, `fromDocument`,
   `migrateDocument`. Catches: version 2 writes with `blockedBy`, version 1
   migration and loading, rejection of invalid `blockedBy` data and
   unsupported versions, and load-without-events. Misses: runtime move and
   cycle behavior, which seam 1 covers.

New error classes (`DependencyCycleError`, `BlockedTaskError`) and the two new
event variants are verified through these two seams, not given seams of their
own. The only system boundary is the clock, already covered by the existing
`manualClock` controlled fake. No new seam is created; these are the highest
stable public seams and the fewest that cover every scenario.

**Answer:** Approved as presented. It is the skill's preferred option (existing
seams, highest stable public surface, fewest seams with complete coverage) and
adds no scope beyond the ticket.

## Decision 2: model routing for execute-stage workers (benchmark adaptation 4)

**Question:** `/execute` resolves the `standard` tier for the test-writer and
implementer dispatches (select-model printed `sonnet`, mapped to `standard`).
`model-catalogue.ts resolve standard` rejects the inventory because it
contains only the benchmark model. Which exact model do the workers run on?

**Answer:** `kimi-k3-high`, the only model in
`.delivery/routing/model-inventory.json`, per benchmark host adaptation 4
(fixed model routing: every tier resolves to the benchmark model). The
catalogue rejection is expected under the fixed inventory and was not treated
as a capability failure. No frontier dispatch was requested
(`complexitySignal: medium`, so `select-model.ts implement` printed
`sonnet`, the standard tier). This adds no scope.

## Decision 3: lint gate absent in the target repository

**Question:** `/execute` step 8 runs the full green gate, lint, and typecheck
in parallel. The target repository has no lint configuration: no biome,
eslint, or prettier config, and no `lint` script in `package.json` (its only
scripts are `test` and `typecheck`). What runs as the lint gate?

**Answer:** Nothing. The lint gate is a no-op for this repository, so no lint
artifact exists beside the green-gate and typecheck artifacts in the review
packet, and no formatter pass ran before the commits (there is no formatter
the lint gate checks). The two gates that exist, the full `bun test` suite
and `tsc --noEmit`, both passed and are persisted. This narrows no check the
repository actually defines.
