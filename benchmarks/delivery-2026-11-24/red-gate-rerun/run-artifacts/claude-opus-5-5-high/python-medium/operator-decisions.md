# Operator decisions for LOCAL-1 (execute stage)

No human operator was available. Each decision below was taken as a careful
operator would from the ticket alone, using the skill's recommended or default
option and never widening scope. The draft stage's own decisions are in
`operator-decisions.md.draft`.

## 1. Work-item provider and the LOCAL-1 file

- **Question:** The repository had no `.delivery/` directory, so
  `work-item-config.ts check` reported no confirmed work-item provider and
  there was no `LOCAL-1` file for the packets' `--ticket`. Confirm a provider
  and restore the work item, or stop?
- **Answer:** The benchmark states that work items are local files, so I
  confirmed `local-files` with `delivery-init.ts --work-items local-files` (the
  remedy the check names) and created the work item from the run's
  `ticket-input.json` through `work-item-provider.ts create`. The provider
  allocated `LOCAL-1`, matching the change's `.delivery.json`. No other item
  was created and the ticket text was not changed.

## 2. Model tier resolution

- **Question:** `model-catalogue.ts resolve standard` finds no standard model
  in the recorded inventory. Which model plays the standard-tier roles (test
  writer, implementer) and the frontier tier?
- **Answer:** The benchmark fixes routing to one model, so every tier resolves
  to `claude-opus-5-5-high`, the only model in
  `.delivery/routing/model-inventory.json`. `select-model.ts implement medium`
  printed `sonnet`, mapped to the standard tier, so the implementer ran on that
  same model.

## 3. Mutation boundary

- **Question:** `delivery-init.ts` printed a doctor line saying the Cursor
  hooks denial hook is not verified, while `stage-gating.ts execute` returned
  `{"allowed":true}` from the runtime manifest, which declares the boundary
  `enforced`. Proceed?
- **Answer:** Proceed. The skill makes the `stage-gating.ts` exit code the
  decision, and it exited 0 with the boundary declared enforced.

## 4. Lint and typecheck commands for the green gates

- **Question:** The repository configures no linter, formatter or type
  checker. Which commands do the lint and typecheck gates run?
- **Answer:** Lint is `ruff check --isolated --select E4,E7,E9,F src tests`
  (pyflakes plus pycodestyle errors, clean on the baseline) and typecheck is
  `mypy src` (clean on the baseline). The lint gate checks no formatting, so
  the pre-commit fix-mode step is the same ruff command with `--fix`. Adopting
  a stricter rule set or reformatting the codebase would widen scope.

## 5. Characterization pass

- **Question:** `characterize.ts check` exited 3, pinning
  `src/ledgerlite/__init__.py` and `src/ledgerlite/errors.py` as referenced by
  no test. What should the characterization tests pin?
- **Answer:** Only behaviour the change could reach: the error family and the
  messages and attributes of the errors the discount code raises or sits
  beside, and that every existing public name stays re-exported from its
  module. The export test checks membership, not the exact list, so adding
  the three new names does not break it. These were committed alone as
  `test: characterize current behaviour` and kept out of the red gate.

## 6. Characterization gate refused quiet test output

- **Question:** The first characterization gate run
  (`characterize-gate-8fe9a8e.json`) exited 0 with every test passing, but the
  gate refused it because pytest's `-q` output does not name the test files.
  Stop, or fix the command?
- **Answer:** Fix the command, not the tests: switch pytest to `-v` so the
  output names each file, and run the gate again on the same commit as
  `characterize-gate-8fe9a8e-run2.json`, which passed. Both reports are kept
  and passed to the holdout review. The red and green commands use `-v` from
  the start.

## 7. Task reconciliation commit after the green gate

- **Question:** Marking the proven tasks in `tasks.md` (step 9) adds a
  docs-only commit after the gated source commit `1bc47c5`, so `test-gate.ts
  verify` reports the green evidence as bound to an earlier commit. Re-run the
  gates at the new head?
- **Answer:** No. Step 10 says not to re-run gates to reconstruct evidence, and
  the later commit changes only `tasks.md`. The review packet carries
  `post-gate-commits.txt`, listing that commit and the one file it touches, so
  the reviewer can see the gated source is the branch's source.

## 8. Holdout review

- **Question:** Run the holdout review in this stage?
- **Answer:** No. The benchmark ends this stage once the reviewer's inputs are
  built (`diff.patch` and `review-packet.md`); a separate reviewer runs it. The
  branch is not pushed and no change is opened.
