# Operator decisions for /draft LOCAL-1

No human operator was available. Each decision below was taken as a careful
operator would, from the ticket alone, using the skill's recommended or default
option and never widening scope.

## 1. Is this a named /draft run? (step 0)

- Question: The skill was loaded by a dispatch that names the draft stage for
  `LOCAL-1`. Is this a named invocation, or an ambiguous load that needs the
  unnamed-load question?
- Answer: Named invocation. The delivery workflow dispatched the draft stage by
  name for `LOCAL-1`, so the run continues at step 1 without the extra question.

## 2. Standard tier cannot be resolved from the inventory

- Question: `model-catalogue.ts resolve standard` fails because the recorded
  inventory holds only `claude-opus-5-5-high`, a frontier model. Stop as a
  capability failure, or proceed?
- Answer: Proceed. The benchmark fixes routing so that every tier resolves to
  `claude-opus-5-5-high`. Wherever a step resolves `standard` or `frontier`,
  that model is used.

## 3. Approve the test seams (step 5a)

- Question: Approve these test seams before authoring the change?
  1. `RateTable`'s public methods (`ledgerlite.fx`) in a new `tests/test_fx.py`,
     covering every exchange-rate rule.
  2. `monthly_revenue` with a real `Ledger` and a real `RateTable`
     (`ledgerlite.reports`) in `tests/test_reports.py`, covering every report
     rule.
  No controlled fake, because there is no clock, file, network or randomness.
- Answer: Approved as proposed. Both are the public interfaces the ticket fixes,
  the report seam already exists for the other reports, and together they are
  the fewest seams that cover every acceptance criterion and numbered rule. Only
  one seam set is viable (the alternatives are private helpers or a stubbed rate
  table, both strictly weaker), so no option brief was needed.

# Operator decisions for /execute LOCAL-1

## 4. Standard tier for the test writer and implementer

- Question: `model-catalogue.ts resolve standard` again fails because the
  inventory lists only `claude-opus-5-5-high`. Stop as a capability failure?
- Answer: No. The benchmark fixes routing to one model, so `standard` and
  `frontier` both resolve to `claude-opus-5-5-high` for the test writer, the
  implementer, and the holdout reviewer.

## 5. Which lint and typecheck commands make up the green gates (step 8)

- Question: The repository configures no linter or type checker. The host's
  ruff (with or without its global configuration) reports 26 findings in files
  this change does not touch, and `ruff format --check` would reformat seven
  untouched files. Which commands are the lint and typecheck gates?
- Answer: Lint is the repository's own documented static check from the README,
  `python3 -m compileall -q src tests` (every module compiles). Typecheck is
  `python3 -m mypy src`, which needs no configuration and is clean on the base
  commit. Adopting ruff would either fail on code outside the change or force
  unrelated reformatting, which widens scope. Because the lint gate has no fix
  mode, there is no formatter to run before commits; new code follows the
  surrounding style by hand.

## 6. Where the characterization tests for `errors.py` live (step 3c)

- Question: `characterize.ts check` pinned `src/ledgerlite/errors.py` because no
  test references it. The plan names no test file for it. Where do the
  characterization tests go?
- Answer: A new `tests/test_errors.py`, committed alone before the change's
  tests as the characterization reference requires. It pins only behaviour the
  change could reach (the `LedgerError` family and the existing errors' fields
  and messages). It will show as an unplanned file in plan drift, which is
  expected and is reported to the holdout reviewer.

## 7. The red gate rejected the run (step 5)

- Question: The red gate on test commit `3565420` exited non-zero because both
  new test files failed at import (pytest exit 2, collection errors) instead of
  failing test by test (exit 1). Rewrite the tests to import inside each test
  and run the gate again, or stop?
- Answer: Stop and escalate. The skill says only the red gate's exit code
  decides and a non-zero exit stops the run with no retry, so re-shaping the
  tests to get a different gate result is not this stage's call. The tests and
  the gate artifact stay on the branch, and an escalation note on `LOCAL-1`
  asks a person to decide and re-run `/execute LOCAL-1`.
