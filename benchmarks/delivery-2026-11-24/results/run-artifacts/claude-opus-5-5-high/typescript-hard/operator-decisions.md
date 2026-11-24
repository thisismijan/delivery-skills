# Operator decisions for /draft LOCAL-1

No human operator was available, so each question the draft stage asks an
operator was answered as a careful operator would from the ticket alone,
taking the recommended or default option and never widening scope.

## 1. Test seam approval (draft step 5a)

**Question.** Approve these test seams before any OpenSpec artifact is authored?

- The public `Board` API in `src/board.ts` (`createTask`, `editTask`,
  `moveTask`, `deleteTask`, the column methods, `undo`, `redo`, `canUndo`,
  `canRedo`, the `historyLimit` option, and `Board.fromSnapshot`), observed
  through `board.snapshot()`, `positionOf`, `getTask`, and `board.events`, on
  the existing `manualClock` fake through `makeBoard` in `test/helpers.ts`.
- The public loaders `parseBoard` and `fromDocument` in `src/persistence.ts`,
  only for "a loaded board starts with an empty history" and for rejecting an
  invalid `historyLimit` passed to a loader.

**Answer.** Approved as proposed. It is one existing, stable, public seam (plus
the existing loader entry points the ticket itself names), it is the highest
seam that proves every rule, and the only boundary needing a controlled fake
is time, which `manualClock` already covers. No new seam, helper module, or
test-only hook is needed. Only one seam set is viable, so no option brief was
required.

## 2. "Redo does not read the clock" versus the event timestamp

**Question.** Every recorded event is stamped by the event log from the board's
clock, and the ticket also requires `redo()` to record a `history.redone`
event. Does "redo does not read the clock" forbid that event timestamp?

**Answer.** No. The rule is read as: the board state redo restores (task id,
number, `createdAt`, `updatedAt`) comes entirely from the recorded operation
and never from a new clock reading. The history event is stamped by the event
log exactly like every other event. This is the only reading under which both
stated rules hold, and it adds no scope.

## 3. Invalid `historyLimit` passed to `parseBoard` or `fromDocument`

**Question.** `fromDocument` today rewraps any library error raised while
rebuilding the board as `PersistenceError`. Should an invalid `historyLimit`
option given to a loader surface as `ValidationError` or as `PersistenceError`?

**Answer.** `ValidationError`. The ticket says an invalid limit is rejected
with `ValidationError` when the board is constructed, and a loader constructs a
board. The bad value is a caller option, not a damaged document, so reporting
it as a persistence failure would mislead. Document errors keep their existing
`PersistenceError` behaviour.

## 4. Column calls that change nothing

**Question.** Does a `renameColumn` to the same name, or a `setWipLimit` to
the current limit, clear the history?

**Answer.** Yes. For task operations the ticket says "succeeds and changes the
board"; for column operations it says only "every successful call", so any
column call that returns without throwing clears the history, and a column
call that throws clears nothing. This follows the ticket's wording and adds no
scope.

## 5. Approach challenge, explain-back, and readiness verdicts

**Question.** Act on the approach-challenger, explain-back, and first-pass
readiness verdicts as routed?

**Answer.** Yes, following `draft-route.ts` exactly as the skill directs, with
no additional scope beyond what each verdict names.

# Operator decisions for /execute LOCAL-1

No human operator was available. The execute skill asked no direct operator
question in steps 1 to 10, but these judgment calls were made where the skill
did not fully determine the action. Each takes the skill's default and adds no
scope.

## 1. Lint gate in a repository with no linter

**Question.** Step 8 runs the green gate, lint, and typecheck. The target
repository configures no linter or formatter (`package.json` has only `test`
and `typecheck`, and no biome, eslint, or prettier is installed). What should
the lint gate run?

**Answer.** Nothing. Inventing or installing a linter would widen scope. For
each source commit a lint artifact (`lint-<commit>.log`) records that lint is
not applicable and why, so the holdout reviewer sees the gap rather than a
missing file. Formatting was matched by hand to the existing code.

## 2. A type error inside the new test file

**Question.** At source commit 2067d47 the suite passed but `tsc --noEmit`
failed in `test/history.test.ts`: the history-event tests typed the operation
kind as `string`, while the ticket's interface types it as `HistoryOperation`.
Fix the source, or send the test back?

**Answer.** Send the test back. The implementer's fix attempt changed no source
and reported the test under "Test contradicts spec", because widening the
source type to `string` would contradict the ticket. Following
`reference/test-contradicts-spec.md`, the test writer corrected only that
test's type annotation to `HistoryOperation`, changing no expectation or
assertion (commit bd0ac39). The gates then passed. This used one of the two
allowed fix attempts.

## 3. Implementation model tier

**Question.** `select-model.ts implement medium` printed `sonnet` (the
standard tier), but the model catalogue cannot resolve a standard model from
the recorded inventory. Which model implements?

**Answer.** The benchmark fixes every tier to the single recorded model,
`claude-opus-5-5-high`, so that model played the standard-tier implementer.
