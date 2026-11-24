# Operator Decisions

## Step 5a — Test seam approval (LOCAL-1)

**Question:** Do you approve the following test seams for `LOCAL-1` (Recurring invoices for retainer clients) before authoring the OpenSpec artifacts?

Proposed seams (recommended):
1. `ledgerlite.dates.add_months` — direct unit seam for calendar month arithmetic (positive, zero, negative months, end-of-month clamping, leap years). Catches month-offset and leap-year edge cases; misses schedule period anchoring and billing behavior.
2. `ledgerlite.recurring.RecurringSchedule` and `BillingPeriod` (with `ledgerlite.errors.ScheduleError`) — direct public contract seam for schedule validation, `change_amount` / `amount_on` ordering and replacement, anchor-based `period(index)` and `periods(start, end)`, and full-period `BillingPeriod.days`. Catches schedule/period invariants and error boundaries; misses invoice generation, line proration, and ledger idempotency.
3. `ledgerlite.recurring.RecurringBiller` with a real in-memory `ledgerlite.ledger.Ledger` — highest public integration seam for generating invoices via `Ledger.create_invoice`, verifying invoice numbering, customer payment terms due dates, part splitting/merging, per-part half-up proration rounding, tax rate application, ledger-owned `(schedule_id, period.start)` idempotency across billers/schedule instances/voids/schedule mutations, and schedule-id independence. No controlled fakes are needed because `Ledger` is deterministic and in-memory.

Rejected alternatives:
- Mocking `Ledger` in `RecurringBiller` tests (misses real `Ledger.create_invoice`, due-date calculation, `ledger.invoices` persistence, and `Invoice.void()` idempotency while adding mock coupling).
- Testing `add_months` and `RecurringSchedule` only indirectly via `RecurringBiller.generate` (cannot cover negative/zero `add_months`, `schedule.period(index)` bounds, or `schedule.amount_on(day)` directly).

**Answer:** Approved. Proceed with the recommended three public seams (`add_months`, `RecurringSchedule`/`BillingPeriod`, and `RecurringBiller` with real `Ledger`) and no added scope.
