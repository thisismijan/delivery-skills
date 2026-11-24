from datetime import date
from decimal import Decimal

from ledgerlite import Customer, LineItem
from ledgerlite.render import render_invoice
from ledgerlite.reports import customer_statement, outstanding_balances, payments_by_month

from support import eur, usd


def test_outstanding_balances_group_by_customer_and_currency(ledger, issued, design_line):
    ledger.add_customer(Customer("aard", "aardvark design", currency="USD"))
    ledger.create_invoice("aard", date(2025, 3, 1), [design_line])
    ledger.create_invoice("acme", date(2025, 3, 2), [design_line])
    ledger.create_invoice("blue", date(2025, 3, 2), [LineItem("Copy", Decimal("1"), eur("300"))])
    paid = ledger.create_invoice("blue", date(2025, 3, 3), [LineItem("Edit", Decimal("1"), eur("50"))])
    ledger.record_payment(paid.number, eur("50"), date(2025, 3, 4))
    ledger.create_invoice("blue", date(2025, 3, 5), [LineItem("X", Decimal("1"), eur("9"))]).void()

    rows = outstanding_balances(ledger)
    assert [(row.customer_id, row.currency, row.open_invoices) for row in rows] == [
        ("aard", "USD", 1),
        ("acme", "USD", 2),
        ("blue", "EUR", 1),
    ]
    assert rows[1].balance == usd("2040.00")
    assert rows[2].balance == eur("300")


def test_payments_by_month_counts_one_currency(ledger, issued):
    euro = ledger.create_invoice("blue", date(2025, 3, 1), [LineItem("Copy", Decimal("1"), eur("80"))])
    ledger.record_payment(issued.number, usd("100"), date(2025, 3, 31))
    ledger.record_payment(issued.number, usd("40"), date(2025, 4, 1))
    ledger.record_payment(euro.number, eur("80"), date(2025, 3, 15))

    months = payments_by_month(ledger, 2025, "USD")
    assert len(months) == 12
    assert months[3] == usd("100")
    assert months[4] == usd("40")
    assert months[1] == usd("0")


def test_statement_runs_a_balance(ledger, issued, design_line):
    ledger.record_payment(issued.number, usd("20.00"), date(2025, 3, 1))
    later = ledger.create_invoice("acme", date(2025, 3, 1), [design_line])
    lines = customer_statement(ledger, "acme", "USD")
    assert [(line.kind, line.reference) for line in lines] == [
        ("invoice", issued.number),
        ("invoice", later.number),
        ("payment", "PAY-0001"),
    ]
    assert lines[-1].balance == usd("2020.00")


def test_render_invoice(ledger, issued):
    ledger.record_payment(issued.number, usd("20"), date(2025, 3, 2))
    text = render_invoice(issued, ledger.customer("acme"))
    assert text.startswith("Invoice INV-0001\nBill to: Acme Corp\n")
    assert "Design work x 10" in text
    assert text.splitlines()[-1].split() == ["Balance", "due", "1,000.00"]
