# Operator decisions

- Question: Approve the smallest complete test proof using direct `FineCalculator` unit tests for policy validation, overdue-day filtering, grace, rounding, cap, and legacy construction, plus one `LoanService` integration test using `MutableClock` to prove return receipts use the configured policy calculator?
  Answer: Approved. The direct calculator seam catches arithmetic and policy rules but does not prove service wiring; the existing service seam catches that wiring but does not independently cover each calculation boundary. `LibraryCalendar` and `MutableClock` are existing controlled collaborators, so no new fake is needed.
