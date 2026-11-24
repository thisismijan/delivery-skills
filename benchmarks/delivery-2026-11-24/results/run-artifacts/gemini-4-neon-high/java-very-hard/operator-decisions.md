# Operator Decisions

## Step 5a: Test seam approval for `LOCAL-1`

**Question:** Do you approve the proposed test seams for `LOCAL-1` before authoring the OpenSpec artifacts?

Proposed seams:
1. Primary seam: `LoanService` public API (`checkout`, `checkoutAny`, `renew`, `exportHistory`, `returnCopy`, `reserve`, `cancelReservation`, `reservationsFor`, `findLoan`, `activeLoanFor`, `activeLoans`, `loanHistory`, `overdueLoans`, `outstandingFines`) wired with real `Catalog`, `MemberRegistry`, `DueDatePolicy`, `LibraryCalendar`, and `FineCalculator`, using the existing `MutableClock` (`src/test/java/com/example/library/MutableClock.java`) as the controlled fake at the `java.time.Clock` boundary.
2. Direct enum seam: `MembershipType.maxActiveLoans()` for the membership category limits (`ADULT` 5, `CHILD` 3, `STAFF` 10).

- **Catches:** Full public contract behaviour across loan limits, rule-precedence ordering, smallest-id available copy selection, renewals (including closed-day roll-forward via real `DueDatePolicy`/`LibraryCalendar` and reservation blocking), barrier-synchronized concurrent execution on a shared `LoanService` instance (double-lending, member limit enforcement, renewal cap, contiguous `L-1..L-n` ids), and CSV export filtering, quoting, line endings, and ordering.
- **Misses:** Unobserved thread schedules that do not occur during finite multi-threaded test runs (synchronization design must guarantee linearizability regardless), and concurrent mutations to `Catalog`/`MemberRegistry` (explicitly out of scope).
- **Rejected alternative:** Introducing separate internal/package-private seams (such as testing `LoanRepository` locking or a standalone CSV helper independently of `LoanService`), which would duplicate coverage without proving end-to-end linearizability and state coordination in `LoanService`.

**Decision:** Approved (recommended minimal existing public seams; scope strictly limited to `LOCAL-1`).
