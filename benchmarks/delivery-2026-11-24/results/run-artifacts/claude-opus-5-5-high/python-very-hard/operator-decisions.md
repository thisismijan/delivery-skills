# Operator decisions for /draft LOCAL-1

No human operator was available. Each decision below was taken the way a
careful operator would take it from the ticket alone, using the skill's
recommended or default option and never widening the scope.

## Step 5a: approve the test seams

**Question.** Do you approve these test seams for LOCAL-1 (recurring invoices)?

1. `ledgerlite.dates.add_months`, called directly. Catches every month
   arithmetic case (forward, backward, zero, clamping to month end, leap
   years). Misses nothing in rule 1.
2. `ledgerlite.recurring.RecurringSchedule` and `BillingPeriod`, called
   directly. Catches period boundaries worked out from the anchor, period
   lookup and listing, the validation errors, and plan amount changes.
   Misses invoice creation.
3. `ledgerlite.recurring.RecurringBiller.generate` against a real in-memory
   `Ledger` with real customers. Catches the invoices actually stored in the
   ledger: numbering, customer, currency, issue and due dates, lines,
   proration and rounding, and that re-runs never bill a period twice.
   Misses nothing the ticket asks for; there is no clock, file, network, or
   database boundary, so no fake is needed.

These are the public interfaces the ticket names, the highest stable seams
that prove each rule, and the fewest that cover every scenario.

**Answer.** Approved as proposed. This is the recommended set: it reuses the
existing `Ledger.create_invoice` path instead of a new seam, needs no fakes,
and no smaller set covers rules 1, 4, 7 and 8, which are stated on
`add_months` and `RecurringSchedule` directly.

# Operator decisions for /execute LOCAL-1

No human operator was available. Each decision below was taken from the
ticket and the skill alone, taking the skill's default and never widening
the scope.

## Model routing: the standard tier

**Question.** The catalogue has no live `standard` model in the recorded
inventory (only `claude-opus-5-5-high` is advertised). Which model writes
the tests?

**Answer.** `claude-opus-5-5-high`. The benchmark fixes routing to this one
model for every tier, so the standard tier is treated as resolved to it.

## Lint and typecheck commands

**Question.** The repository configures no linter or type checker; its
README names only `python3 -m pytest -q` and `python3 -m compileall -q src`.
`ruff` and `mypy` are on PATH, but a user-level ruff configuration flags
style the repository uses on purpose (for example `Decimal("0")`, which the
approved design's interface itself uses) and ruff's formatter would rewrite
eight existing files. Which commands are the lint and typecheck gates?

**Answer.** Lint is `ruff check --isolated --select E9,F --line-length 100`
over `src` and `tests` (syntax errors and pyflakes defects only, ignoring
user configuration, so no style the repository does not follow is imposed).
Typecheck is `python3 -m mypy src`. Both pass on the base code. Because the
lint gate checks no formatting, there is no formatter to run in fix mode
before commits, and no existing file is reformatted.

## Characterization pass

**Question.** `characterize.ts check` listed `src/ledgerlite/errors.py` as
pinned (no test references it). What should be pinned?

**Answer.** Only the behaviour the change can reach: every existing error is
a `LedgerError`, and each error's message and attributes as the current code
produces them. Committed alone as `test: characterize current behaviour`;
its gate passed (14 tests).

## Red gate refused the new tests

**Question.** The red gate exited non-zero: pytest ended with exit code 2
(the new test modules could not be imported because `ledgerlite.dates`,
`ledgerlite.recurring` and `ScheduleError` do not exist yet), and the gate
accepts only a test failure, exit code 1. Should the tests be restructured
and the red gate run again?

**Answer.** No. Step 5 says only the gate's exit code decides and a non-zero
exit is stop and escalate with no merge request, and the skill gives the red
gate no retry loop. The run stops here; the escalation is recorded as a note
on LOCAL-1, and a person decides whether the tests should be restructured
(for example importing the new modules inside each test, so each test fails
on its own) before /execute is run again.
