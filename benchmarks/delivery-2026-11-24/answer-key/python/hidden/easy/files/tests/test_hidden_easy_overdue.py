from datetime import date
from decimal import Decimal

from ledgerlite import Customer, Ledger, LineItem, Money

DUE = date(2025, 3, 31)


def _book():
    ledger = Ledger()
    ledger.add_customer(Customer("acme", "Acme Corp", currency="USD", payment_terms_days=30))
    line = LineItem("Design work", Decimal("10"), Money.of("85.00", "USD"), Decimal("0.20"))
    invoice = ledger.create_invoice("acme", date(2025, 3, 1), [line])
    assert invoice.due_date == DUE
    return ledger, invoice


def test_due_date_itself_is_not_overdue_but_the_next_day_is():
    _, invoice = _book()
    assert invoice.is_overdue(DUE) is False
    assert invoice.is_overdue(date(2025, 4, 1)) is True
    assert invoice.is_overdue(date(2026, 1, 1)) is True


def test_before_due_date_is_not_overdue():
    _, invoice = _book()
    assert invoice.is_overdue(date(2025, 3, 1)) is False
    assert invoice.is_overdue(date(2025, 3, 30)) is False


def test_fully_paid_invoice_is_never_overdue():
    ledger, invoice = _book()
    ledger.record_payment(invoice.number, Money.of("1020.00", "USD"), date(2025, 4, 10))
    assert invoice.is_overdue(date(2025, 4, 11)) is False
    assert invoice.is_overdue(date(2025, 4, 5)) is False
    assert invoice.is_overdue(date(2030, 1, 1)) is False


def test_part_paid_invoice_is_overdue_after_due_date():
    ledger, invoice = _book()
    ledger.record_payment(invoice.number, Money.of("1000.00", "USD"), date(2025, 3, 20))
    assert invoice.is_overdue(DUE) is False
    assert invoice.is_overdue(date(2025, 4, 1)) is True
    assert invoice.balance_due() == Money.of("20.00", "USD")


def test_void_invoice_is_never_overdue():
    _, invoice = _book()
    invoice.void()
    assert invoice.is_overdue(date(2025, 4, 1)) is False
    assert invoice.is_overdue(date(2030, 1, 1)) is False


def test_zero_total_invoice_is_never_overdue():
    ledger, _ = _book()
    empty = ledger.create_invoice("acme", date(2025, 3, 1))
    assert empty.is_overdue(date(2025, 6, 1)) is False
    free = ledger.create_invoice(
        "acme", date(2025, 3, 1), [LineItem("Courtesy call", Decimal("1"), Money.of("0", "USD"))]
    )
    assert free.is_overdue(date(2025, 6, 1)) is False
