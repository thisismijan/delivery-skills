# ledgerlite

A small invoicing library for a freelance business: customers, invoices with
taxed line items, payments, CSV import of line items, and a few reports.

All amounts are `Money` values backed by `decimal.Decimal`. Floats are
refused. Rounding is half-up to cents and happens at a few stated points:
each line's net amount, each line's tax, and nothing else on a plain invoice.

## Layout

```
src/ledgerlite/
  money.py        Money, Decimal conversion, half-up rounding
  customer.py     Customer and payment terms
  invoice.py      LineItem, Invoice, InvoiceStatus
  payment.py      Payment
  ledger.py       Ledger: stores customers, invoices, payments; numbering
  csv_import.py   CSV import of line items
  reports.py      outstanding balances, payments by month, statements
  render.py       plain-text invoice rendering
  errors.py       LedgerError and its subclasses
tests/            pytest suite
```

## Example

```python
from datetime import date
from decimal import Decimal
from ledgerlite import Customer, Ledger, LineItem, Money

ledger = Ledger()
ledger.add_customer(Customer("acme", "Acme Corp", currency="USD", payment_terms_days=30))
invoice = ledger.create_invoice(
    "acme",
    date(2025, 3, 1),
    [LineItem("Design work", Decimal("10"), Money.of("85.00", "USD"), Decimal("0.20"))],
)
ledger.record_payment(invoice.number, Money.of("500.00", "USD"), date(2025, 3, 10))
print(invoice.balance_due())   # USD 520.00
```

## Running the tests

Requires Python 3.12 and pytest. There are no other dependencies.

```
python3 -m pytest -q
```

`pyproject.toml` puts `src/` on the path for pytest, so no install step is
needed. To check that every module compiles:

```
python3 -m compileall -q src
```
