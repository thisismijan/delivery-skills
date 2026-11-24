# Operator decisions for LOCAL-1 draft

No human operator is available in this benchmark. Decisions are made as a
careful operator would, taking the skill's recommended or default option and
never widening scope.

## Step 5a — Test seam approval

Question: Approve the derived test seams for the OpenSpec change?

Answer: Yes — approve the seam set as derived.

Selected seams (smallest complete proof of the acceptance criteria):

- Seam A — `FineCalculator(FinePolicy, LibraryCalendar)#fineFor(LocalDate dueOn, LocalDate returnedOn)`:
  the highest stable public seam. Proves rules 1-7 (overdue-day range, closed
  days ignored, grace days free, single rounding on the total, cap per loan,
  scale of exactly 2). Catches the per-date rule logic; misses loan integration
  and policy validation.
- Seam B — `FineCalculator(FinePolicy, LibraryCalendar)#fineFor(Loan loan, LocalDate asOf)`:
  proves rule 8 (loan-based entry uses the loan's due date and return date, or
  `asOf` for an active loan). Catches active-vs-returned delegation; the
  per-date details are covered by Seam A.
- Seam C — `FinePolicy` record validation: proves rule 7 (negative
  `dailyRate`/`graceDays`/`capPerLoan` -> `IllegalArgumentException`; null rate
  or cap -> `NullPointerException`; zero allowed for all three).
- Seam D — `FineCalculator(BigDecimal dailyRate)#fineFor(Loan, asOf)`:
  existing seam, proves rule 9 (legacy constructor keeps current behaviour).
  Already covered by `FineCalculatorTest`; kept green, no new tests.

System boundary: `LibraryCalendar` is a real in-memory value object with
deterministic `isClosed`, used directly via `alwaysOpen()` and
`closedSundaysAnd(...)`. No fake is needed; `Clock`/wall-clock time is not
involved because dates are passed explicitly. `Loan` is a real value object
constructed in tests.

This is the fewest seam set that covers every acceptance criterion; no smaller
viable alternative exists (`LoanService` would be a lower, more coupled seam).

## Execute stage — model routing

Question: Which model is the implementation worker and the holdout reviewer?

Answer: Per the host adaptation, the benchmark fixes model routing to a single
model. `select-model.ts implement medium` returned `sonnet` (mapped to the
standard tier) and `select-model.ts review` returned `opus` (mapped to the
frontier tier); both tiers resolve to the only advertised model, `glm-5.2-high`,
which is the model for every tier. No scope was widened.

## Execute stage — lint and typecheck commands

Question: What are the lint and typecheck gates for this Maven project, which
has no dedicated linter or formatter plugin?

Answer: Use the Java compiler as the type checker. Typecheck runs
`mvn -q test-compile` (compiles main and test sources); lint runs
`mvn -q clean compile` (main sources compile cleanly). Both are real compile
gates; they are run sequentially rather than in parallel because concurrent
Maven builds on the same `target/` directory can corrupt build output. The
green gate runs the full suite via `mvn -q test`. No formatter is run because
the project configures none.
