# Monthly revenue report across currencies

## Context

We invoice clients in US dollars, euros, and pounds, but we account in one
home currency. The existing `payments_by_month` report only counts one
currency and silently ignores the rest, so month-end revenue has to be
rebuilt in a spreadsheet. We want a monthly revenue report that converts
every payment into the home currency at the exchange rate for the day the
money arrived, broken down by customer.

## User stories

- As a bookkeeper closing the month, I want a revenue report that converts every payment into our home currency at the rate for the day it arrived, so that I no longer rebuild month-end revenue in a spreadsheet.

## What to build

We keep a table of exchange rates into the home currency, entered by date.
Rates are not published every day (weekends, holidays), so the rate for a
day is the most recent rate entered on or before that day. If there is no
such rate, the conversion fails with a specific error rather than guessing.

The report covers one calendar month. Each payment received in that month
is converted on its own received date and rounded to cents on its own, and
only then added up. Customers appear once each, with their converted total
and how many payments they made in the month.

Rules:

Exchange rates:

1. `RateTable(base_currency)` creates an empty table converting into
   `base_currency`. An invalid currency code raises `ValueError`.
2. `add_rate(currency, on, rate)` records that on `on`, one unit of
   `currency` is worth `rate` units of the base currency. `rate` must be
   greater than zero, otherwise `ValueError`. Adding a rate for the base
   currency itself raises `ValueError`. Adding a rate for a currency and date
   that already have one replaces the earlier rate.
3. `rate_for(currency, on)` returns `Decimal("1")` for the base currency,
   with no rates needed. For any other currency it returns the rate with the
   latest date on or before `on`. A rate dated after `on` is never used.
4. If there is no rate for `currency` on or before `on`, `rate_for` raises
   `MissingRateError`, whose `currency` and `on` attributes are the currency
   and date that were asked for. `MissingRateError` is a `LedgerError`.
5. `convert(money, on)` returns `money.amount × rate_for(money.currency, on)`
   as `Money` in the base currency, rounded half-up to cents. It raises
   `MissingRateError` in the same cases as `rate_for`.

The report:

6. `monthly_revenue(ledger, year, month, rates)` covers every payment in the
   ledger whose `received_on` is in that calendar month, first and last day
   included. Payments in other months are ignored entirely, including for
   rate lookups.
7. Each payment is converted with `rates.convert(payment.amount,
   payment.received_on)`, so it is rounded to cents individually before any
   adding up.
8. A payment belongs to the customer of the invoice it was paid against.
   There is one row per customer with at least one payment in the month;
   other customers do not appear.
9. A row's `total` is the sum of that customer's converted payments, in the
   base currency, and its `payment_count` is how many payments were summed.
   `customer_name` is the customer's name in the ledger.
10. Rows are ordered by `total`, largest first. Customers with equal totals
    are ordered by `customer_id`, ascending.
11. The report's `total` is the sum of the row totals; its `currency` is the
    rate table's base currency; `year` and `month` are as requested. A month
    with no payments gives no rows and a total of zero in the base currency.
12. If any payment in the month cannot be converted, the report raises
    `MissingRateError` for it instead of returning a partial report.
13. A `month` outside 1 to 12 raises `ValueError`.

## Interface

In `ledgerlite/errors.py`:

```python
class MissingRateError(LedgerError):
    currency: str
    on: datetime.date
```

New module `ledgerlite/fx.py`:

```python
class RateTable:
    def __init__(self, base_currency: str) -> None: ...
    base_currency: str
    def add_rate(self, currency: str, on: datetime.date, rate: Decimal) -> None: ...
    def rate_for(self, currency: str, on: datetime.date) -> Decimal: ...
    def convert(self, money: Money, on: datetime.date) -> Money: ...
```

In `ledgerlite/reports.py`:

```python
@dataclass(frozen=True)
class CustomerRevenue:
    customer_id: str
    customer_name: str
    total: Money
    payment_count: int

@dataclass(frozen=True)
class MonthlyRevenueReport:
    year: int
    month: int
    currency: str
    rows: tuple[CustomerRevenue, ...]
    total: Money

def monthly_revenue(
    ledger: Ledger, year: int, month: int, rates: RateTable
) -> MonthlyRevenueReport: ...
```

The existing reports keep working as they do now.

## Acceptance criteria

- [ ] Given a rate table with rates entered on some dates, When a payment is converted on a day without its own rate, Then the latest earlier rate is used, and with no earlier rate `MissingRateError` names the currency and date
- [ ] Given payments in several currencies across months, When `monthly_revenue` runs for one month, Then each payment in that month is converted and rounded on its own and summed into one row per customer, largest total first
- [ ] Given a payment in the month that cannot be converted, When the report runs, Then it raises `MissingRateError` instead of returning a partial report

The numbered rules under What to build are part of these criteria.

## Out of scope

- Fetching exchange rates from an outside source.
- Changing how the existing reports, including `payments_by_month`, behave.

## Blocked by

None.
