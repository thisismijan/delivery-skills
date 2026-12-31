# Workflow: hillclimb

Optional, operator-invoked loop that improves one measured metric in small, verified steps. It changes one lever at a time and keeps only the changes that a repeatable measurement proves. It is never part of `/delivery auto`, and no stage starts it for the operator. Requires no run ledger and no `/delivery init`.

## Trigger

**Event:** the operator invokes `/delivery hillclimb <target metric>` in a runtime session with cwd = **target repo**. Without that command, this workflow does not run.

## Hard rules

- **Opt-in only.** Never start this workflow from `auto`, from a stage handoff, or from your own judgment. Offer it as a command, then wait.
- **Pin before you change.** Do not edit anything until the baseline and the evaluation fixture are pinned.
- **One lever per iteration.** Each iteration tests one hypothesis. Never bundle unrelated edits.
- **Keep only verified wins.** Revert a neutral or worse lever at once. A claim with a missing benchmark check is `Inconclusive`.

## Steps

### 1. Pin the baseline and the harness

Name the metric, the command that measures it, and the fixture it runs on (data, config, build flags, and tool versions). Run the baseline and write the numbers to `.review/hillclimb-<slug>/log.md` (when `.review/` is gitignored; otherwise report them inline). Answer all seven questions in `reference/benchmark-checklist.md` for the baseline, as a `Key: answer` evidence block in the same log. Run `bun "${FACTORY_ROOT}/scripts/project-skills.ts" check-benchmark <evidence-path> --context verify`. Verify: the check exits `0`. A non-zero exit means the baseline is `Inconclusive` (`SPIKE MORE` in a research context). Name the missing check and stop before any edit.

### 2. Set the stop condition

Write three things before the first iteration:
1. The target value of the metric.
2. The maximum number of iterations.
3. The safety floor: every invariant that must not regress, such as the existing test suite, error count, correctness checks, and any limit from `.agents/skills/design-principles/SKILL.md`.

Verify: the target, the iteration limit, and at least one safety-floor check with its command are in the log before iteration 1.

### 3. Change one lever

Choose one lever. A lever is one change that tests one hypothesis. Write the hypothesis and the predicted effect in the log, then make only that change. Verify: `git diff --stat` shows only the files that this lever needs, and the log names the single hypothesis they test.

### 4. Re-measure and decide

Run the pinned harness on the pinned fixture with at least 5 alternating runs of baseline and candidate. Record the median, the min-max range, and the error count for each side. Check the safety floor. Answer the seven benchmark questions again for this claim, and run `check-benchmark` as in Step 1. Keep the lever only when the median beats the baseline by more than the run-to-run range, the error count did not rise, the safety floor holds, and `check-benchmark` exits `0`. Otherwise revert the lever now with `git restore` for tracked edits. Mark a missing check `Inconclusive`. Verify: the log shows the median, range, and error count for both sides, a keep or revert decision, and `git status --short` shows no edit from a reverted lever.

### 5. Lock each win

For every kept lever, add a durable regression test or eval that fails on the old behavior and passes on the new one. Run it, and run the safety-floor checks again. Make the new kept result the baseline for the next iteration. Return to Step 3 until the target is met or the iteration limit is reached. Verify: each kept lever has a named test or eval that you ran green, and the log lists the final median against the first baseline.

## Error recovery

| Failure | Fix |
|---------|-----|
| The metric is noisy and the range spans the claimed gain | Treat the result as `Inconclusive`, fix the source of noise or add runs, and re-run Step 4 before you keep anything |
| `check-benchmark` exits non-zero for the baseline or a candidate | Name the missing question, measure it, and re-run `project-skills.ts check-benchmark`; until it exits `0`, the claim stays `Inconclusive` |
| A kept lever breaks a safety-floor check | Revert that lever with `git restore`, record the failing command, and do not retry the same change |
| Two levers were edited together | Revert both, then re-apply them one at a time from Step 3 |
| Iteration limit reached before the target | Stop, report the best verified median and each kept lever, and let the operator decide whether to raise the limit |
| No durable test or eval can lock a win | Revert the lever, or ask the operator to accept the risk in their own words; never keep an unlocked win silently |

## Never

- Never add this workflow to `/delivery auto` or run it without the operator's command.
- Never change the fixture, the harness, or the safety floor after Step 2 to make a lever look better.
- Never keep a lever on one run, on a mean, or on a number that lacks the error count.
- Never push, merge, or edit tracker or forge state during `/delivery hillclimb`.

## Terminal stops

- Baseline is `Inconclusive` and the missing check is named.
- Target met with every kept win locked by a test or eval.
- Iteration limit reached with the best verified result reported.

## Ledger writes

- None. `/delivery hillclimb` never creates or mutates a run ledger.
