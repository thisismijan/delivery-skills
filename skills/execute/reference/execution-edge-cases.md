# Execution edge cases

This applies when `/execute` hits one of the rare branches below: a characterization pass (step 3c), implementation model edge cases (step 6), a test contradicting the spec or held-out samples (step 8), a lowered-bar guard failure (step 9), or a non-approve holdout verdict route (step 11).

## Characterization pass

This applies at step 3c when `characterize.ts check` exits 3 and lists `pinned` files.

Before step 4, dispatch the `test-writer` in characterization mode with those
files and the code map, to pin what they do today. Run its tests with
`bun "${FACTORY_ROOT}/scripts/test-gate.ts" "<reviewDir>/characterize-command.json" green --out "<reviewDir>/characterize-gate-<commit>.json"`; they
must pass on the current code. Commit them alone as
`test: characterize current behaviour` before the change's tests, and keep
them out of the red gate. A failing run stops + escalates.

## Implementation model edge cases

This applies at step 6 when the change-meta read exits non-zero or `select-model.ts` prints `opus`.

- If the meta read exits non-zero (a change drafted before this file existed,
  or a corrupt file), **do not guess**: treat it as no defended case and use
  `sonnet` (PRD §9: absent a recorded, defended complexity case, Sonnet).
- If the semantic selection prints `opus`, the recorded justification must
  appear in the MR description. At the `max` level `select-model.ts` prints
  `opus` for every implementation; the justification is then the run's level,
  and the MR description says so.
- When `--rounds` or `--fix-attempt` reaches the escalate thresholds from
  `config.ts` (`MODEL_ESCALATE_AFTER_ROUNDS` / `MODEL_ESCALATE_AFTER_FIX_ATTEMPTS`,
  both default 2), selection also prints `opus`. Name that reason in the
  stage summary; it is not a complexity justification for the MR.

## A test that contradicts the spec

This applies at step 8 when the implementer's handoff lists a failing test under **Test contradicts spec**.

Do not dispatch the implementer for that test. Dispatch the `test-writer` once
with the work item, the spec scenario, and that line, to correct only the named
test to the spec's contract. It never removes or loosens any other assertion.
Then re-run the green gate. The holdout review still checks every test against
the spec. A second contradiction on the same test stops and escalates.

## Held-out samples

This applies at step 8, once the green gate passes, when `design.md` records held-out samples.

Run them once. Dispatch the `test-writer` with only the samples under
`.review/<changeName>/held-out-samples/` and their labels, to add one test file
that runs the rule over them and changes no other test. A case the rule gets
wrong is kept in that file as a recorded miss with its label, so the suite
stays green and the miss stays visible. Re-run the green gate and persist it as
`held-out-gate-<source-commit>.json` with the other evidence for the holdout
review. Never send a miss to the implementer: a rule fixed against held-out
samples has made them samples it was written from. Name every miss under
"What the checks do not prove" instead.

## Lowered-bar guard failure

This applies at step 9 when `bar-guard.ts` exits 3 (an undeclared `loweredBar` hit or a newly added `### Bar exemptions` entry in `design.md`).

Count the failure against the `maxFixAttempts` repair budget. Rebuild the
implementer's packet with `<reviewDir>/bar-guard.json` as evidence and dispatch
the `implementer` to restore the weakened tests or remove the suppression or
stub. Never permit the implementer to add or edit `### Bar exemptions` in
`design.md`. Re-run the green gates (step 8) and `bar-guard.ts` (step 9). When
the repair budget is exhausted, or when a legitimate exemption needs operator
approval in `design.md`, stop and escalate (NEEDS_HUMAN) before holdout review.

## Verdict routes other than approve

This applies at step 11 when `review-route.ts` prints an `action` other than `approve`.

- **`fix`** → dispatch the `implementer` subagent to address the verdict
  `findings`, format and update the spec in that fix commit as step 8 says,
  re-run the **green gate** (step 8), increment `attempt`, and **go back to
  step 10** (re-review runs fresh: it does not see the fixer's reasoning).
  **No MR is created during the fix loop.** If two failed fixes share the same
  assumption, apply the premise checkpoint from step 8 before any third fix.
- **`escalate`** → push the branch (`git push -u origin <changeName>`) so a
  human can inspect the work, post the `reason` (and any `findings`) as a
  selected-provider note, and stop (NEEDS_HUMAN). **Do not open an MR**; the
  review did not pass and the human decides what happens next.

## Resuming an idle-stopped worktree

This applies when an operator approved recovery for a key stopped with reason
`worker idle` via `scripts/idle-recovery.ts apply` and the run resumes
`/execute` in the preserved worktree.

- **`resumeFrom: "implement"`** — `idle-recovery.ts` verified a satisfied
  `red-gate-*.json` artifact whose expected test hashes still match the
  preserved worktree. Keep that red-gate commit and artifact intact, skip
  re-running Steps 4–5, and start at Step 6 (implementation). Every downstream
  gate (green gate in Step 8, `bar-guard.ts` and `risk-zones.ts` in Step 9,
  independent holdout review in Step 10–11) stays fully in force.
- **`resumeFrom: "red-gate"`** — test changes are saved in the preserved
  worktree without a satisfied red-gate artifact yet. Verify those tests match
  the approved spec scenarios, complete any missing test cases, and run Step 5
  (red gate) before implementing.
- **`resumeFrom: "execute-fresh"`** — no prior worktree changes exist; run
  `/execute` cleanly from Step 1 against the approved spec.
