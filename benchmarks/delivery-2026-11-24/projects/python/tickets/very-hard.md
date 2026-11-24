# Recurring invoices for retainer clients

## Context

Several clients pay a monthly retainer. Every month someone copies last
month's invoice, fixes the dates, and hopes they remembered the client who
bills on the 31st, the plan that went up mid-month, or the retainer that
ended on the 10th. We want recurring schedules that generate the invoices
for us: on the right day every month, charging the right amount when a plan
changes or ends part-way through a month, and safe to run as often as we
like without billing anyone twice.

## User stories

- As a bookkeeper billing retainer clients, I want recurring schedules that generate each month's invoice with the right date and amount, so that nobody copies invoices by hand and no client is billed twice.

## What to build

A schedule bills one customer a fixed plan amount every month, starting on
an anchor date. Each month's bill covers one billing period. The billing
day is the anchor's day of the month; in a month too short for it, the bill
goes out on that month's last day instead, and the following month goes
back to the anchor's day. (A schedule anchored on 31 January bills on
28 February and then on 31 March, not 28 March.)

The plan amount can change from a given date. If the change takes effect
part-way through a billing period, that period's invoice charges each plan
for the days it was in effect. A schedule can also have a last day; the
final period is then billed only up to that day, as a share of the full
period.

Generating invoices for a date range creates the invoices for the billing
periods that start in that range. Running it again, for the same range or an
overlapping one, never creates a second invoice for a period that already
has one.

Rules:

Month arithmetic:

1. `add_months(day, months)` returns the date `months` calendar months after
   `day` (before it, when `months` is negative), keeping `day`'s day of the
   month. When the target month has fewer days, it returns the last day of
   the target month. `months` may be zero.

Billing periods:

2. Period number `k` (counting from 0) of a schedule starts on
   `add_months(anchor, k)` and ends on the day before
   `add_months(anchor, k + 1)`. Periods are always worked out from the
   anchor, never from the previous period's start.
3. `BillingPeriod.end` is the last day of the period and is included in it.
   `BillingPeriod.days` is the number of days in the period, counting both
   the first and last day. A `BillingPeriod` always describes the full
   period, even when the schedule ends inside it.
4. `schedule.period(index)` returns period number `index`. A negative index
   raises `ValueError`, and so does an index whose period would start after
   the schedule's `ends_on`.
5. `schedule.periods(start, end)` returns, in order, every period whose
   start date is on or after `start` and on or before `end`. A period that
   started before `start` is not included, even if it overlaps the range.
   Periods before the anchor, and periods starting after `ends_on`, do not
   exist. If `end` is before `start` it raises `ValueError`.

Plan amounts and the end date:

6. The schedule's `amount` must be greater than zero, otherwise
   `ScheduleError`. `ends_on`, when given, is the last day billed; it must
   not be before the anchor, otherwise `ScheduleError`. With no `ends_on`
   the schedule never ends.
7. `schedule.change_amount(effective, amount)` makes `amount` the plan amount
   from `effective` onwards. It raises `ScheduleError` if `effective` is
   before the anchor, if `amount` is not greater than zero, or if `amount`
   is in a different currency from the schedule's amount. Changes may be
   added in any order. A second change with the same effective date replaces
   the first.
8. `schedule.amount_on(day)` returns the amount from the change with the
   latest effective date on or before `day`, or the schedule's original
   amount if there is none.

Generating invoices:

9. `RecurringBiller(ledger).generate(schedule, start, end)` creates one
   invoice in the ledger for each period in `schedule.periods(start, end)`
   that has not been generated before, and returns the new invoices in
   period order. If `end` is before `start` it raises `ValueError`.
10. Each invoice is for the schedule's customer, in the currency of the
    schedule's amount, issued on the period's start date, and due according
    to the customer's payment terms (the ledger's normal due date).
11. The days billed for a period run from its start to its end, or to
    `ends_on` if that comes first. The billed days are split into parts at
    every change whose effective date is after the period's start and on or
    before the last billed day. Next-door parts that charge the same amount
    are one part. A change effective on the period's start date simply sets
    that period's amount; it does not split it.
12. Each part becomes one line, in date order, with quantity 1, the
    schedule's tax rate, and the description
    `"{description} {first day} to {last day}"` with both days of that part
    in ISO format (for example `"Retainer 2025-01-31 to 2025-02-27"`). A
    fully billed period with one part gets one line covering the whole
    period.
13. A line's unit price is the amount in effect during that part when the
    whole period is billed as one part. Otherwise (the period has more than
    one part, or the schedule ends before the period's end) every line's
    unit price is `amount × part days / period days`, rounded half-up to
    cents, where `period days` is `BillingPeriod.days` of the full period and
    both day counts include their first and last day. Each part is rounded
    on its own.
14. Generation is keyed by the schedule's `schedule_id` and the period's
    start date, and that record belongs to the ledger. Any `RecurringBiller`
    on the same ledger, given any `RecurringSchedule` object with the same
    `schedule_id`, skips a period that already has an invoice. Schedules with
    different ids are independent, even for the same customer and dates.
15. A period that has been generated is never generated again, even if its
    invoice was later voided or the schedule's amounts changed afterwards.
    Existing invoices are not modified by a later run.

## Interface

In `ledgerlite/errors.py`:

```python
class ScheduleError(LedgerError): ...
```

New module `ledgerlite/dates.py`:

```python
def add_months(day: datetime.date, months: int) -> datetime.date: ...
```

New module `ledgerlite/recurring.py`:

```python
@dataclass(frozen=True)
class BillingPeriod:
    start: datetime.date
    end: datetime.date
    @property
    def days(self) -> int: ...

class RecurringSchedule:
    def __init__(
        self,
        schedule_id: str,
        customer_id: str,
        description: str,
        anchor: datetime.date,
        amount: Money,
        tax_rate: Decimal = Decimal("0"),
        ends_on: datetime.date | None = None,
    ) -> None: ...
    schedule_id: str
    customer_id: str
    description: str
    anchor: datetime.date
    tax_rate: Decimal
    ends_on: datetime.date | None
    def change_amount(self, effective: datetime.date, amount: Money) -> None: ...
    def amount_on(self, day: datetime.date) -> Money: ...
    def period(self, index: int) -> BillingPeriod: ...
    def periods(self, start: datetime.date, end: datetime.date) -> list[BillingPeriod]: ...

class RecurringBiller:
    def __init__(self, ledger: Ledger) -> None: ...
    def generate(
        self, schedule: RecurringSchedule, start: datetime.date, end: datetime.date
    ) -> list[Invoice]: ...
```

Invoices are created through the existing `Ledger.create_invoice`, so they
are numbered and stored like any other invoice and appear in
`ledger.invoices`.

## Acceptance criteria

- [ ] Given a schedule anchored on a late day of the month, When its billing periods are listed, Then each period starts on the anchor's day or that month's last day, worked out from the anchor every time
- [ ] Given a plan change or an end date inside a billing period, When that period is generated, Then it is billed as one line per part, each priced as a share of the full period and rounded on its own
- [ ] Given periods already generated for a schedule id on a ledger, When generation runs again over the same or an overlapping range, Then no period gets a second invoice and existing invoices are unchanged

The numbered rules under What to build are part of these criteria.

## Out of scope

- Billing intervals other than monthly.
- Changing or regenerating invoices that have already been created.

## Blocked by

None.
