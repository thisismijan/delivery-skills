from datetime import date
from decimal import Decimal

import pytest

from ledgerlite import Customer, Ledger, LineItem, Money
from ledgerlite.errors import LedgerError, MissingRateError
from ledgerlite.fx import RateTable
from ledgerlite.reports import CustomerRevenue, MonthlyRevenueReport, monthly_revenue


def m(amount: str, currency: str) -> Money:
    return Money.of(amount, currency)


def _ledger() -> Ledger:
    ledger = Ledger()
    ledger.add_customer(Customer("acme", "Acme Corp", currency="USD"))
    ledger.add_customer(Customer("blue", "Blue Fin Studio", currency="EUR"))
    ledger.add_customer(Customer("crane", "Crane & Co", currency="GBP"))
    ledger.add_customer(Customer("dune", "Dune Labs", currency="USD"))
    return ledger


def _invoice(ledger: Ledger, customer_id: str, currency: str):
    line = LineItem("Retainer", Decimal("1"), m("100000", currency))
    return ledger.create_invoice(customer_id, date(2024, 1, 1), [line], currency=currency)


def _pay(ledger: Ledger, invoice, amount: str, on: date) -> None:
    ledger.record_payment(invoice.number, m(amount, invoice.currency), on)


# Exchange rates


def test_base_currency_rate_is_one_without_any_rates():
    rates = RateTable("USD")
    assert rates.base_currency == "USD"
    assert rates.rate_for("USD", date(2025, 3, 1)) == Decimal("1")
    assert rates.convert(m("12.345", "USD"), date(2025, 3, 1)) == m("12.35", "USD")
    with pytest.raises(ValueError):
        RateTable("dollars")


def test_rate_is_latest_on_or_before_the_date():
    rates = RateTable("USD")
    rates.add_rate("EUR", date(2025, 3, 7), Decimal("1.09"))
    rates.add_rate("EUR", date(2025, 3, 3), Decimal("1.05"))
    rates.add_rate("EUR", date(2025, 3, 10), Decimal("1.11"))
    assert rates.rate_for("EUR", date(2025, 3, 3)) == Decimal("1.05")
    assert rates.rate_for("EUR", date(2025, 3, 6)) == Decimal("1.05")
    assert rates.rate_for("EUR", date(2025, 3, 7)) == Decimal("1.09")
    assert rates.rate_for("EUR", date(2025, 3, 9)) == Decimal("1.09")
    assert rates.rate_for("EUR", date(2025, 12, 31)) == Decimal("1.11")

    rates.add_rate("EUR", date(2025, 3, 7), Decimal("1.20"))
    assert rates.rate_for("EUR", date(2025, 3, 8)) == Decimal("1.20")


def test_missing_rate_error_names_currency_and_date():
    rates = RateTable("USD")
    rates.add_rate("EUR", date(2025, 3, 10), Decimal("1.10"))
    with pytest.raises(MissingRateError) as caught:
        rates.rate_for("EUR", date(2025, 3, 9))
    assert caught.value.currency == "EUR"
    assert caught.value.on == date(2025, 3, 9)
    assert isinstance(caught.value, LedgerError)

    with pytest.raises(MissingRateError) as caught:
        rates.convert(m("5.00", "GBP"), date(2025, 4, 1))
    assert (caught.value.currency, caught.value.on) == ("GBP", date(2025, 4, 1))


def test_add_rate_validation():
    rates = RateTable("USD")
    with pytest.raises(ValueError):
        rates.add_rate("EUR", date(2025, 3, 1), Decimal("0"))
    with pytest.raises(ValueError):
        rates.add_rate("EUR", date(2025, 3, 1), Decimal("-1.1"))
    with pytest.raises(ValueError):
        rates.add_rate("USD", date(2025, 3, 1), Decimal("1"))


def test_convert_rounds_half_up_into_base_currency():
    rates = RateTable("USD")
    rates.add_rate("EUR", date(2025, 3, 1), Decimal("1.08345"))
    rates.add_rate("GBP", date(2025, 3, 1), Decimal("1.5"))
    assert rates.convert(m("10.00", "EUR"), date(2025, 3, 2)) == m("10.83", "USD")
    assert rates.convert(m("0.01", "GBP"), date(2025, 3, 2)) == m("0.02", "USD")
    assert rates.convert(m("0.01", "GBP"), date(2025, 3, 2)).currency == "USD"


# The report


def test_single_currency_month_needs_no_rates():
    ledger = _ledger()
    invoice = _invoice(ledger, "acme", "USD")
    _pay(ledger, invoice, "250.00", date(2025, 3, 3))
    _pay(ledger, invoice, "100.50", date(2025, 3, 28))

    report = monthly_revenue(ledger, 2025, 3, RateTable("USD"))
    assert isinstance(report, MonthlyRevenueReport)
    assert report.rows == (CustomerRevenue("acme", "Acme Corp", m("350.50", "USD"), 2),)
    assert report.total == m("350.50", "USD")


def test_each_payment_converts_at_its_own_date():
    ledger = _ledger()
    invoice = _invoice(ledger, "blue", "EUR")
    _pay(ledger, invoice, "100.00", date(2025, 3, 10))
    _pay(ledger, invoice, "100.00", date(2025, 3, 20))
    rates = RateTable("USD")
    rates.add_rate("EUR", date(2025, 3, 1), Decimal("1.10"))
    rates.add_rate("EUR", date(2025, 3, 15), Decimal("1.20"))
    rates.add_rate("EUR", date(2025, 3, 25), Decimal("9.99"))

    report = monthly_revenue(ledger, 2025, 3, rates)
    assert report.rows == (CustomerRevenue("blue", "Blue Fin Studio", m("230.00", "USD"), 2),)


def test_each_payment_is_rounded_before_summing():
    ledger = _ledger()
    invoice = _invoice(ledger, "crane", "GBP")
    for day in (3, 4, 5):
        _pay(ledger, invoice, "10.01", date(2025, 3, day))
    rates = RateTable("USD")
    rates.add_rate("GBP", date(2025, 3, 1), Decimal("1.5"))

    report = monthly_revenue(ledger, 2025, 3, rates)
    # 10.01 * 1.5 = 15.015 -> 15.02, three times; rounding the sum would give 45.05
    assert report.rows[0].total == m("45.06", "USD")
    assert report.total == m("45.06", "USD")


def test_month_boundaries_are_inclusive():
    ledger = _ledger()
    invoice = _invoice(ledger, "acme", "USD")
    _pay(ledger, invoice, "1.00", date(2025, 1, 31))
    _pay(ledger, invoice, "10.00", date(2025, 2, 1))
    _pay(ledger, invoice, "20.00", date(2025, 2, 28))
    _pay(ledger, invoice, "300.00", date(2025, 3, 1))
    _pay(ledger, invoice, "4000.00", date(2024, 2, 15))  # same month, other year

    report = monthly_revenue(ledger, 2025, 2, RateTable("USD"))
    assert report.rows == (CustomerRevenue("acme", "Acme Corp", m("30.00", "USD"), 2),)


def test_payments_outside_the_month_need_no_rate():
    ledger = _ledger()
    usd_invoice = _invoice(ledger, "acme", "USD")
    eur_invoice = _invoice(ledger, "blue", "EUR")
    _pay(ledger, usd_invoice, "75.00", date(2025, 3, 12))
    _pay(ledger, eur_invoice, "500.00", date(2025, 4, 1))

    report = monthly_revenue(ledger, 2025, 3, RateTable("USD"))
    assert [row.customer_id for row in report.rows] == ["acme"]
    assert report.total == m("75.00", "USD")


def test_missing_rate_in_month_fails_the_report():
    ledger = _ledger()
    usd_invoice = _invoice(ledger, "acme", "USD")
    eur_invoice = _invoice(ledger, "blue", "EUR")
    _pay(ledger, usd_invoice, "75.00", date(2025, 3, 2))
    _pay(ledger, eur_invoice, "50.00", date(2025, 3, 4))
    rates = RateTable("USD")
    rates.add_rate("EUR", date(2025, 3, 5), Decimal("1.10"))

    with pytest.raises(MissingRateError) as caught:
        monthly_revenue(ledger, 2025, 3, rates)
    assert caught.value.currency == "EUR"
    assert caught.value.on == date(2025, 3, 4)


def test_groups_by_customer_across_invoices_and_currencies():
    ledger = _ledger()
    acme_usd = _invoice(ledger, "acme", "USD")
    acme_eur = _invoice(ledger, "acme", "EUR")
    acme_usd_2 = _invoice(ledger, "acme", "USD")
    blue = _invoice(ledger, "blue", "EUR")
    _pay(ledger, acme_usd, "100.00", date(2025, 6, 2))
    _pay(ledger, acme_eur, "100.00", date(2025, 6, 3))
    _pay(ledger, acme_usd_2, "40.00", date(2025, 6, 30))
    _pay(ledger, blue, "10.00", date(2025, 6, 15))
    rates = RateTable("USD")
    rates.add_rate("EUR", date(2025, 5, 30), Decimal("1.25"))

    report = monthly_revenue(ledger, 2025, 6, rates)
    assert report.rows == (
        CustomerRevenue("acme", "Acme Corp", m("265.00", "USD"), 3),
        CustomerRevenue("blue", "Blue Fin Studio", m("12.50", "USD"), 1),
    )
    assert report.total == m("277.50", "USD")


def test_rows_ordered_by_total_then_customer_id():
    ledger = _ledger()
    for customer_id, amount in (("dune", "50.00"), ("crane", "80.00"), ("acme", "50.00"), ("blue", "120.00")):
        invoice = _invoice(ledger, customer_id, "USD")
        _pay(ledger, invoice, amount, date(2025, 7, 9))

    report = monthly_revenue(ledger, 2025, 7, RateTable("USD"))
    assert [row.customer_id for row in report.rows] == ["blue", "crane", "acme", "dune"]
    assert [row.customer_name for row in report.rows] == [
        "Blue Fin Studio",
        "Crane & Co",
        "Acme Corp",
        "Dune Labs",
    ]


def test_report_header_and_empty_month():
    ledger = _ledger()
    invoice = _invoice(ledger, "acme", "USD")
    _pay(ledger, invoice, "10.00", date(2025, 3, 3))
    rates = RateTable("EUR")
    rates.add_rate("USD", date(2025, 1, 1), Decimal("0.9"))

    report = monthly_revenue(ledger, 2025, 3, rates)
    assert (report.year, report.month, report.currency) == (2025, 3, "EUR")
    assert report.total == m("9.00", "EUR")

    empty = monthly_revenue(ledger, 2025, 8, rates)
    assert empty.rows == ()
    assert empty.total == m("0", "EUR")
    assert empty.total.currency == "EUR"
    assert (empty.year, empty.month) == (2025, 8)


def test_month_must_be_one_to_twelve():
    ledger = _ledger()
    for month in (0, 13, -1):
        with pytest.raises(ValueError):
            monthly_revenue(ledger, 2025, month, RateTable("USD"))
