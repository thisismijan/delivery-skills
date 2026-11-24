# An invoice can tell whether it is overdue on a given date

## Why

We chase late invoices by hand at the moment, scrolling the ledger and
comparing due dates with the calendar. Before we build reminders we need the
invoice itself to answer one question reliably: "is this invoice overdue on
this date?" The date is passed in so the answer does not depend on the
machine's clock and can be asked about any day, past or future.

## What should happen

An invoice is overdue on a date when that date is after its due date and
there is still money left to pay on it. The due date itself is the last day
to pay, so on the due date an invoice is not yet overdue. Paying part of the
invoice does not stop it being overdue; only paying all of it does. A void
invoice is never overdue.

## Acceptance criteria

1. `invoice.is_overdue(on)` returns `False` when `on` is on or before the
   invoice's `due_date`, and `True` when `on` is any later day and the
   invoice still has a balance due.
2. On the due date itself the result is `False`; on the day after, it is
   `True` (for an invoice with a balance due).
3. An invoice with nothing left to pay is never overdue, on any date. That
   covers an invoice that has been paid in full, and an invoice whose total
   is zero.
4. A part-paid invoice (some payments recorded, balance still above zero) is
   overdue after its due date, exactly like an unpaid one.
5. A void invoice is never overdue, on any date.
6. The method does not change the invoice.

## Interface

In `ledgerlite/invoice.py`, add a method to the existing `Invoice` class:

```python
def is_overdue(self, on: datetime.date) -> bool: ...
```

Nothing else in the public interface changes.
