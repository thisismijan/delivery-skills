# ledgerlite benchmark notes

Base repository: `repo/`, a Python 3.12 invoicing library (`src/ledgerlite`,
859 source lines across 10 modules, 34 pytest tests). Its only dependency is pytest.
Suite: `python3 -m pytest -q`; typecheck: `python3 -m compileall -q src`;
there is no lint command. Hidden tests are self-contained files under `tests/` named
`test_hidden_<level>_*.py`, and pytest runs with `--import-mode=importlib`, so
they cannot collide with a test file a model adds.

## easy: An invoice can tell whether it is overdue on a given date (6 tests)

`Invoice.is_overdue(on)`. The tests cover these cases. On the due date the
invoice is not overdue, and the day after it is. Days before the due date are
not overdue. A fully paid invoice is never overdue, even before its last
payment date. A part-paid invoice is overdue after the due date. A void invoice
is never overdue. An invoice with zero total (no lines, or a zero-priced line)
is never overdue.

## medium: Discount codes on invoices (12 tests)

`PercentageDiscount`, `FixedDiscount`, `DiscountError`, and
`Invoice.apply_discount`, `remove_discount`, `discounts`, and `discount_total`,
plus the changed `tax_total` and `total`. The tests cover these rules:

- With no discounts, the totals are unchanged and the discount total is zero.
- Percentage discounts come off before tax.
- Fixed codes stack, in the order they were applied.
- The percentage is taken from the full subtotal, whichever order the codes are applied in.
- Only one percentage code is allowed.
- Codes cannot repeat. The check ignores case and applies across both kinds.
- The invoice is left unchanged after a rejected discount.
- The discount is capped at the subtotal, so the total and tax are zero. This
  includes a 100% code combined with a fixed code.
- Rounding is half-up, at 4.985 → 4.99 and for the scaled tax at 1.125 → 1.13.
- Tax is scaled across mixed line tax rates.
- Constructor validation covers percent outside (0, 100], a non-positive fixed
  amount, and a blank code. A fixed code in another currency raises
  `CurrencyMismatchError`.
- `remove_discount` ignores case, and an unknown code raises.
- The balance and status follow the discounted total.
- `InvoiceStateError` is raised after a payment and on a void invoice.

## hard: Monthly revenue report across currencies (15 tests)

`ledgerlite.fx.RateTable`, `MissingRateError`, and `reports.monthly_revenue`
with `CustomerRevenue` and `MonthlyRevenueReport`.

Rate table tests:

- The base currency's rate is 1 with no rates entered.
- The rate used is the latest one on or before the date, and rates can be added
  in any order.
- Adding a rate for the same date replaces the earlier one.
- `MissingRateError` carries `currency` and `on` and is a `LedgerError`.
- Rate validation covers a zero or negative rate and a rate for the base currency.
- `convert` rounds half-up (0.015 → 0.02) and returns the base currency.

Report tests:

- A month in the base currency alone needs no rates.
- Each payment converts at its own date's rate, and a later rate is ignored.
- Each payment is rounded before summing (45.06, not 45.05).
- Month boundaries are inclusive, and the same month of another year is excluded.
- Payments outside the month need no rate.
- A missing rate inside the month raises, naming the payment's date.
- Payments are grouped by customer across invoices and currencies, with counts.
- Rows are ordered by total descending, then by customer id.
- The report header (year, month, currency) is checked, and an empty month has
  no rows and a zero total in the base currency.
- A month outside 1 to 12 raises `ValueError`.

## very-hard: Recurring invoices for retainer clients (22 tests)

`ledgerlite.dates.add_months`, `ledgerlite.recurring` (`BillingPeriod`,
`RecurringSchedule`, `RecurringBiller`), and `ScheduleError`.

Month arithmetic tests (2):

- Month-end clamping, including Feb 29 and the 30th.
- Going back to the 31st after a short month.
- Year rollover, zero months, and negative months.

Billing period tests (4):

- Period starts are worked out from the anchor, so they do not drift (Jan 31,
  Feb 28, Mar 31, Apr 30, May 31).
- Each period ends the day before the next one starts, and `days` counts both ends.
- A leap-year period has the right length.
- `periods(start, end)` selects by start date, inclusive on both ends. A period
  that started earlier is excluded, there are no periods before the anchor, and
  a reversed range raises `ValueError`.
- `period(-1)` raises `ValueError`.

Plan amount tests (2):

- `amount_on` uses the latest change, changes can be added out of order, and a
  same-day change replaces the earlier one.
- `ScheduleError` is raised for a zero amount, `ends_on` before the anchor, a
  change before the anchor, a change in a foreign currency, and a non-positive
  change.

Generation tests (9):

- Each invoice has the right customer, currency, issue date, due date (from the
  customer's terms), single line, tax, and line description.
- Only periods starting in the range are generated.
- A mid-period change is prorated by day (32.26 and 135.48).
- Each prorated part rounds half-up (3.525 → 3.53).
- A change on a clamped period start is not prorated.
- Two changes split a period into three parts.
- Neighbouring parts with the same amount merge, but parts that are not next to
  each other do not.
- The final period is cut at `ends_on` and prorated over the full period's
  days: 310 × 10/31 = 100.00. When `ends_on` is the period end there is no
  proration, and when it is the period start the invoice bills one day.
  `periods()` and `period()` stop at the end date.
- A change inside a final period that ends early is prorated over the full
  30-day period.

Idempotency tests (5):

- Re-running a range creates nothing.
- An overlapping range adds only the new periods.
- The generation record belongs to the ledger. A new biller with a rebuilt
  schedule of the same id creates nothing, and another ledger starts fresh.
- Different schedule ids are independent.
- A period is not regenerated after its invoice is voided or the plan changes,
  and the existing invoice is untouched.

## Reference patches

Each patch includes the source change and a few visible tests. These are the
source lines each one adds:

| Level | Source lines added |
| --- | --- |
| easy | 12 |
| medium | 95 |
| hard | 116 |
| very-hard | 252 |

The patches add 27, 122, 157, and 311 lines in total, including their tests.
