# Operator decisions for the LOCAL-1 draft stage

No human operator is available in this benchmark, so each question the skill
asks the operator is answered here by taking the recommended/default option
and never widening scope.

## Step 5a — test seam approval

Question: which test seams prove the new dependency, work-order, and
persistence behaviour, and are they approved for the spec?

Answer: approved. Use the existing public-API seam the library already
exercises through `bun test` against `src/` (the `Board` methods, the
`EventLog`, and the persistence functions in `src/persistence.ts`). It is the
highest stable public seam, it already covers behaviour of the same shape
(columns, tasks, events, save/load), and a single seam is the smallest
complete proof for every acceptance criterion:

- `addBlocker`/`removeBlocker`/`blockersOf`/`unfinishedBlockers`/`dependentsOf`
  are public `Board` methods, observable through return values and the event
  log.
- `DependencyCycleError` and `BlockedTaskError` are thrown from public `Board`
  methods and inspectable on the error objects.
- `nextActionable()` is a public `Board` method returning `Task[]`.
- `migrateDocument`, `toDocument`, `serializeBoard`, `fromDocument`, and
  `parseBoard` are public exports of `src/persistence.ts`.

What this seam catches: every public behaviour the ticket names, including
event ordering, error types and their payload properties, and the round-trip
shape of saved documents.

What this seam misses: nothing material — the ticket has no UI, no network,
no filesystem, and no concurrency, so no system boundary needs a controlled
fake. The clock seam already in use (`manualClock` in `test/helpers.ts`)
covers timestamp determinism, which the new events reuse.

No second viable seam set exists, so `reference/seam-options.md` adds no
further choice.
