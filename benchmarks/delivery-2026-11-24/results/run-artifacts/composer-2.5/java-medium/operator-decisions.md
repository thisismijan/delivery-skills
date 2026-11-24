# Operator decisions (benchmark stand-in)

## Test seam approval (draft step 5a)

**Question:** Approve the selected test seams for proving the fine-policy behaviour?

**Answer:** Approved. Use `FineCalculatorTest` as the single stable public seam: add cases for `FinePolicy` validation, `fineFor(LocalDate, LocalDate)` with grace days, closed calendar days, cap, rounding, and unchanged behaviour of `FineCalculator(BigDecimal)`. Do not add a separate `LoanService` integration seam; the ticket keeps `LoanService` unchanged and `fineFor(Loan, LocalDate)` is covered indirectly through calculator tests.

## Build stage: red gate command

**Question:** Maven does not print repository-relative test paths; how should the red gate name the new test files?

**Answer:** Run `ls` on each expected test path before `mvn -B -o test` in the gate argv so the output contains those paths. Compile failure is the intended red result because the test writer cannot add production stubs.

## Build stage: lint and typecheck

**Question:** The repository defines no lint or typecheck scripts. What should the green stage run?

**Answer:** Use `javac --release 21 -Xlint:all,-serial -Werror` on main sources for lint, and `javac --release 21` on main and test sources with the Maven test classpath for typecheck, with class output under scratch folders in the review directory.