# Operator decisions (draft stage, LOCAL-1)

No operator was available. Each decision below was taken from the ticket alone, using the skill's recommended or default option.

1. **Question:** Is this a named `/draft` run (step 0)?
   **Answer:** Yes. The task names the draft stage for `LOCAL-1`, so no extra confirmation question was asked.

2. **Question:** Which model id goes in the model inventory?
   **Answer:** `claude-sonnet-5-5-high` only, as the benchmark rules say. Every tier (standard, frontier) was treated as resolved to it, although `model-catalogue.ts resolve` does not list it.

3. **Question:** Approve the test seams (step 5a)?
   **Answer:** Approved the smallest complete set, one seam: the public `Invoice` API in `tests/test_invoice.py`, with payments recorded through the existing `Ledger.record_payment` fixture path. Alternatives rejected: testing a private discount calculator, and testing through `render_invoice`. Persisted in `design.md`.

4. **Question:** Should discounts also appear in the plain-text invoice rendering?
   **Answer:** No. The ticket does not ask for it, so scope was not widened. The gap is named in the proposal's Impact section as a follow-up.

5. **Question:** In which order are errors checked when several apply (the ticket does not say)?
   **Answer:** Invoice state first, then currency, then duplicate code, then second percentage discount. This mirrors how `add_line` already checks state and then currency. Written into the spec.

6. **Question:** What error does a percent that is not a finite number raise?
   **Answer:** `DiscountError`, since the ticket says any percent outside 0 to 100 raises it. A float still raises `TypeError`, as every other amount in the repository does. Added as a scenario after the approach challenge.

7. **Question:** Should the MCP tool inventory be recorded?
   **Answer:** No. The confirmed provider is `local-files`, which needs no host tools.

8. **Question:** The repository had no OpenSpec scaffold. Initialise one?
   **Answer:** Yes, `openspec init --tools none`, so the change could be created and validated. The scaffold is committed with the change.

9. **Question:** Board sync to `ready`?
   **Answer:** Ran it as the skill says. It was skipped by the script because the repository has no confirmed board map. Nothing else was done.

# Operator decisions (build stage, LOCAL-1)

1. **Question:** Which model runs the test writer and the implementer?
   **Answer:** `claude-sonnet-5-5-high` for both, as the benchmark rules say. `select-model.ts implement` printed `sonnet` (standard tier), which resolves to that model. The model inventory from the draft stage was reused.

2. **Question:** The characterization check pinned `errors.py` and `__init__.py` as untested. Pin them?
   **Answer:** Yes, as the skill says. `tests/test_errors.py` pins the error family, the error messages and attributes, and that the current public names are exported (a subset check, so adding names does not break it). Committed alone as `test: characterize current behaviour`; its gate passed and it is kept out of the red gate.

3. **Question:** The first red run stopped at an import error during collection, which the red gate refuses (exit 2, not a test failure). Stop or fix the tests?
   **Answer:** Fixed the tests. No test passed without the implementation, so the skill's stop case did not apply. The new names are now read from the `ledgerlite` module when each test runs, so the missing behaviour shows as failing tests. No assertion was weakened. The failed run's artifact (`red-gate-519d670.json`) is kept beside the passing one (`red-gate-266155a.json`).

4. **Question:** Where do the new tests go?
   **Answer:** A new file, `tests/test_invoice_discounts.py`, on the same public `Invoice` seam the design names, so the existing tests in `tests/test_invoice.py` stay collectable during the red gate.

5. **Question:** The repository has no formatter, linter or type checker. What do the lint and typecheck gates run?
   **Answer:** Lint is `python3 -m compileall -q src tests`, the check the README names. Typecheck is a warnings-as-errors import of the package (`PYTHONPATH=src python3 -W error -c "import ledgerlite ..."`), because no type checker is configured or installed. Adding one would widen the scope. The first typecheck run failed only because I forgot `PYTHONPATH=src`; its log is kept as `typecheck-427eeec-attempt1-bad-command.log` and the corrected run passed.

6. **Question:** Board sync to `in-progress`?
   **Answer:** Ran it as the skill says. The script skipped it because the repository has no confirmed board map. Nothing else was done.

7. **Question:** Which tasks to mark done in `tasks.md`?
   **Answer:** All of them, since every scenario has a passing test in the green gate (107 tests) and the implementation task is proven by the same run.

8. **Question:** Plan drift or red-zone findings?
   **Answer:** None. `plan-drift.json` reports no unplanned files and no size overrun, and the red-zone check on the diff found nothing.
