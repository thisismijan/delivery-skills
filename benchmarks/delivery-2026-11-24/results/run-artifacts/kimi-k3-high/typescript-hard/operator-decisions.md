# Operator decisions — /draft LOCAL-1

No human operator is available in this benchmark. Each decision below was made
as a careful operator would, from the ticket alone, taking the skill's
recommended or default option and never widening scope.

## Model routing (benchmark rule 4)

- Question: which model does each resolved tier dispatch to?
- Answer: the benchmark fixes routing. `.delivery/routing/model-inventory.json`
  lists `kimi-k3-high` as the only advertised model; every tier (`standard`,
  `frontier`) is treated as resolved to `kimi-k3-high`, and every named
  subagent role is performed by that same model following
  `$FACTORY_ROOT/agents/<name>.md` verbatim, because this host cannot start
  subagents.

## Step 5a — test seam approval

- Question: approve the derived test seams before any OpenSpec artifact is
  authored?
- Answer: approved as derived. One seam set is viable, so no options brief
  applies. The selected seams are all existing, stable, public seams; no new
  seam is introduced:

  1. The `Board` public API in `src/board.ts` — the seam `test/board.test.ts`
     already uses: the recorded operations (`createTask`, `editTask`,
     `moveTask`, `deleteTask`), the new `undo()` / `redo()` / `canUndo()` /
     `canRedo()`, and the public observers (`snapshot()`, `allTasks()`,
     `tasksIn()`, `getTask()`, `hasTask()`, `positionOf()`). Catches every
     state-restoration rule (exact fields including `updatedAt`, column,
     order), id/number monotonicity after undoing a create, `historyLimit`
     eviction and validation, column-change and load resets, WIP-limit
     exemption, no-op and failed operations leaving history untouched, and new
     operations clearing redo. Misses: event payloads (seam 2) and
     persistence-loaded boards (seam 3).
  2. The `EventLog` through `board.events` in `src/events.ts` — the seam
     `test/events.test.ts` already uses (`all()`, `ofType()`, `forTask()`).
     Catches: exactly one `history.undone` / `history.redone` event per
     successful undo/redo with the right `operation` and `taskId`, no `task.*`
     events from undo/redo, and no event when undo/redo returns `false`.
     Misses: board state equality (seam 1).
  3. The persistence entry points — `Board.fromSnapshot` in `src/board.ts` and
     `parseBoard` / `fromDocument` in `src/persistence.ts`, the seams
     `test/persistence.test.ts` already uses. Catches: a loaded board starts
     with an empty history (`canUndo()` false, `undo()` returns `false`).
     Misses: all operation behaviour (seam 1).

  Controlled fake: the only system boundary that needs one is the clock. The
  existing `manualClock` in `src/clock.ts`, injected through the existing
  `BoardOptions.clock` (wrapped by `test/helpers.ts` `makeBoard`), covers it;
  no new fake is added.

  Coverage limit stated for the record: these seams prove library behaviour
  only. Keyboard shortcut handling is out of scope per the ticket, so no UI
  seam is needed.

---

# Operator decisions — /execute LOCAL-1

## Model routing (benchmark rule 4)

- Question: which exact model does each resolved tier dispatch to?
- Answer: unchanged from draft. `.delivery/routing/model-inventory.json` already
  lists `kimi-k3-high` as the only advertised model, so `standard` and
  `frontier` both resolve to `kimi-k3-high`. Every named subagent role
  (test-writer in characterization and normal mode, implementer) is performed
  by that model following `$FACTORY_ROOT/agents/<name>.md` verbatim, because
  this host cannot start subagents.

## Step 3c — characterization pin for src/index.ts

- Question: `characterize.ts check` exited 3, pinning `src/index.ts` ("no test
  references it"), and `reference/characterization.md` is not present in this
  factory install. What counts as pinning?
- Answer: take the skill's default. The test-writer prompt's characterization
  mode defines the pin: tests that pin down what the file does today, passing
  on the current code, covering only behaviour the change could plausibly
  reach. The change re-exports the new event types through the barrel, so the
  pin covers the barrel's current public surface, committed as its own test
  commit before the red gate.

## Step 8 — lint gate

- Question: the skill runs the green gate, lint, and typecheck in parallel,
  but this repository defines no lint script and no biome, eslint, or prettier
  configuration. What runs as the lint gate?
- Answer: take the default option and never widen scope: install nothing. The
  lint gate is recorded as not configured for this repository, with a lint
  artifact saying so, and the typecheck (`tsc --noEmit`) and green gate
  (`bun test`) run as named. Formatting follows the repository's existing
  style by hand.
