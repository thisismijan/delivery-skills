from datetime import date

import pytest

from ledgerlite import (
    Customer,
    DuplicateCustomerError,
    InvoiceStateError,
    PaymentError,
    UnknownCustomerError,
    UnknownInvoiceError,
)

from support import usd


def test_invoice_numbers_are_sequential(ledger):
    first = ledger.create_invoice("acme", date(2025, 1, 1))
    second = ledger.create_invoice("blue", date(2025, 1, 2))
    assert (first.number, second.number) == ("INV-0001", "INV-0002")
    assert second.currency == "EUR"
    assert ledger.invoices == (first, second)


def test_duplicate_customer_is_rejected(ledger):
    with pytest.raises(DuplicateCustomerError):
        ledger.add_customer(Customer("acme", "Another Acme"))


def test_unknown_lookups_raise(ledger):
    with pytest.raises(UnknownCustomerError):
        ledger.create_invoice("nobody", date(2025, 1, 1))
    with pytest.raises(UnknownInvoiceError):
        ledger.invoice("INV-9999")


def test_overpayment_is_rejected(ledger, issued):
    with pytest.raises(PaymentError):
        ledger.record_payment(issued.number, usd("1020.01"), date(2025, 3, 5))
    assert ledger.payments == ()


def test_payment_ids_and_date_range(ledger, issued):
    first = ledger.record_payment(issued.number, usd("100"), date(2025, 3, 5))
    second = ledger.record_payment(issued.number, usd("100"), date(2025, 4, 5), method="card")
    assert (first.payment_id, second.payment_id) == ("PAY-0001", "PAY-0002")
    assert ledger.payments_between(date(2025, 3, 1), date(2025, 3, 31)) == [first]
    assert ledger.payments_between(date(2025, 3, 5), date(2025, 4, 5)) == [first, second]


def test_cannot_pay_a_void_invoice(ledger, issued):
    issued.void()
    with pytest.raises(InvoiceStateError):
        ledger.record_payment(issued.number, usd("10"), date(2025, 3, 5))


def test_payment_before_issue_is_rejected(ledger, issued):
    with pytest.raises(PaymentError):
        ledger.record_payment(issued.number, usd("10"), date(2025, 2, 28))


def test_invoices_for_customer(ledger, issued):
    ledger.create_invoice("blue", date(2025, 3, 2))
    assert ledger.invoices_for("acme") == [issued]
