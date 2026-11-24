# Operator Decisions

## Step 5a: Test Seam Approval (`LOCAL-1`)

**Question:** Approve the proposed test seams for `LOCAL-1` ("Fairer overdue fines: grace period, cap per loan, no charge for closed days") before authoring OpenSpec artifacts:
1. `FinePolicy` constructor (`new FinePolicy(dailyRate, graceDays, capPerLoan)`) for policy validation and zero-value acceptance (Rule 7).
2. `FineCalculator` public API (`new FineCalculator(FinePolicy, LibraryCalendar)`, `new FineCalculator(BigDecimal)`, `fineFor(LocalDate, LocalDate)`, `fineFor(Loan, LocalDate)`, `dailyRate()`) with real `LibraryCalendar` and `Loan` objects for overdue day counting, closed-day exclusion, grace period, single total `HALF_UP` rounding, cap clamping, scale-2 formatting, active/returned loan delegation, and legacy compatibility (Rules 1-6, 8, 9).
3. `LoanService` public API (`returnCopy`, `outstandingFines`) with a policy-configured `FineCalculator` and the existing `MutableClock` test double for end-to-end return fine reporting without modifying `LoanService` or `LibraryCalendar` (Rule 8).

Alternative rejected: testing exclusively through `LoanService` (misses direct coverage of `fineFor(LocalDate, LocalDate)` and `FinePolicy` validation and adds unnecessary setup for date arithmetic edge cases).

**Decision:** Approved as recommended. The three public seams cover every acceptance criterion and numbered rule without widening scope or introducing new test doubles or internal hooks.
