from datetime import date
from decimal import Decimal

import pytest

from ledgerlite import CurrencyMismatchError, InvoiceStateError, InvoiceStatus, LineItem, Money

from support import usd


def test_line_rounds_net_and_tax_separately():
    line = LineItem("Hours", Decimal("1.5"), usd("33.33"), Decimal("0.075"))
    assert line.net() == usd("50.00")  # 49.995 rounds up
    assert line.tax() == usd("3.75")
    assert line.gross() == usd("53.75")


def test_invoice_totals(issued):
    issued.add_line(LineItem("Hosting", Decimal("1"), usd("12.50")))
    assert issued.subtotal() == usd("862.50")
    assert issued.tax_total() == usd("170.00")
    assert issued.total() == usd("1032.50")


def test_due_date_comes_from_customer_terms(issued):
    assert issued.issue_date == date(2025, 3, 1)
    assert issued.due_date == date(2025, 3, 31)


def test_status_moves_from_open_to_paid(ledger, issued):
    assert issued.status is InvoiceStatus.OPEN
    ledger.record_payment(issued.number, usd("500.00"), date(2025, 3, 10))
    assert issued.status is InvoiceStatus.PARTIALLY_PAID
    assert issued.balance_due() == usd("520.00")
    ledger.record_payment(issued.number, usd("520.00"), date(2025, 3, 20))
    assert issued.status is InvoiceStatus.PAID
    assert issued.is_paid()


def test_lines_are_frozen_once_paid(ledger, issued, design_line):
    ledger.record_payment(issued.number, usd("1.00"), date(2025, 3, 2))
    with pytest.raises(InvoiceStateError):
        issued.add_line(design_line)


def test_line_currency_must_match(issued):
    with pytest.raises(CurrencyMismatchError):
        issued.add_line(LineItem("Travel", Decimal("1"), Money.of("40", "EUR")))


def test_void_invoice(issued):
    issued.void()
    assert issued.status is InvoiceStatus.VOID
    with pytest.raises(InvoiceStateError):
        issued.void()


def test_tax_rate_must_be_a_fraction():
    with pytest.raises(ValueError):
        LineItem("Hours", Decimal("1"), usd("10"), Decimal("20"))
