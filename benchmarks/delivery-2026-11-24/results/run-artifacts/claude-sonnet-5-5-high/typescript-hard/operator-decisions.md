# Operator decisions for LOCAL-1 (draft stage)

No operator was available. Each decision below was taken from the ticket alone, using the skill's recommended or default option and without widening scope.

## Step 5a: test seam approval

- Question: do you approve the proposed test seams for the undo and redo change?
- Proposed seams: the existing public `Board` interface (`createTask`, `editTask`, `moveTask`, `deleteTask`, the column operations, the new `undo`, `redo`, `canUndo`, `canRedo`), read back through `board.snapshot()`, `board.tasksIn()` and `board.events`; and the existing `parseBoard`, `fromDocument` and `Board.fromSnapshot` loaders for the "loaded boards start empty" cases. Time is controlled with the existing `manualClock`, so no new fake is needed.
- Answer: approved. It is the highest stable public seam, it is the only seam the ticket's rules are stated against, and a single set is viable, so there is nothing to choose between.

## Step 2 and step 4: scripted verdicts

- Question: dispatch the ticket assessor and the feasibility analyst?
- Answer: no. The structure and feasibility scripts both reported a skip with a good, atomic, feasible verdict, so the skills' default is to copy the scripted verdict and record the skip.

## Step 7a to 7c: complexity signal

- Question: skip the approach challenge, explain-back and readiness review?
- Answer: no. The scripted feasibility verdict rates the work medium, and only a low signal may skip the challenge and the readiness review. Explain-back runs on every draft.

## Interpretation choices recorded in the change design

- Renaming a column to its current name, or setting a limit to its current value, is still a successful column call, so it clears the history. The ticket says every successful call clears it.
- An invalid `historyLimit` passed with `parseBoard` or `fromDocument` is a mistake by the caller, so it is rejected with `ValidationError` rather than reported as a damaged saved document.
- "Redo does not read the clock" is applied to the task's own timestamps. The `history.redone` event is stamped by the event log like every other event.

# Operator decisions for LOCAL-1 (build stage)

## Model inventory and routing

- Question: which models may the stage use, and which does each tier resolve to?
- Answer: the inventory in `.delivery/routing/model-inventory.json` already lists only `claude-sonnet-5-5-high`, my own model id, so I kept it. The standard tier (test writer, implementer) and the frontier tier (holdout review) all resolve to it, as the benchmark fixes.

## Step 3: ticket status

- Question: move the ticket to in-progress?
- Answer: ran the sync as the skill says. It skipped with the reason that the repository has no confirmed board map, so the ticket status was left as it is.

## Step 6: implementation model

- Question: which model implements the change?
- Answer: the draft's complexity signal is medium and `select-model.ts` printed `sonnet`, which maps to the standard tier, so I played the implementer on that tier.

## Step 8: lint gate

- Question: what is the lint command?
- Answer: the repository defines no lint or format tool (only `bun test` and `tsc --noEmit`), so no formatter ran and I recorded a lint artifact that says the gate does not apply. The type check and the full suite were the green gates.

## Step 8: a test that contradicted the spec

- Question: the implementer found the "a move to the current place is not recorded" test failing on correct behaviour. Fix the source or the test?
- Answer: as the test writer, I re-derived the value from the spec. The call moved a task that was not at the bottom of its column, so it was a real move. I corrected that one setup line and left every assertion as it was. I also fixed two type errors in the same file, with no change to what any test asserts.

## Step 9: README

- Question: document the new methods in the README?
- Answer: no. The approved change does not list the README, and the stage adds no scope the plan does not name.
