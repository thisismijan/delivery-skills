from datetime import date
from decimal import Decimal

import pytest

from ledgerlite import Customer, CurrencyMismatchError, InvoiceStateError, Ledger, LineItem, Money
from ledgerlite.errors import DiscountError, LedgerError
from ledgerlite.invoice import FixedDiscount, InvoiceStatus, PercentageDiscount


def usd(amount: str) -> Money:
    return Money.of(amount, "USD")


def _invoice(*lines: tuple[str, str]):
    """Each line is (unit price, tax rate) with quantity 1."""
    ledger = Ledger()
    ledger.add_customer(Customer("acme", "Acme Corp", currency="USD"))
    items = [
        LineItem(f"Item {i}", Decimal("1"), usd(price), Decimal(rate))
        for i, (price, rate) in enumerate(lines)
    ]
    return ledger, ledger.create_invoice("acme", date(2025, 5, 1), items)


def test_no_discounts_leaves_totals_unchanged():
    _, invoice = _invoice(("100.00", "0.20"), ("50.00", "0"))
    assert invoice.discounts == ()
    assert invoice.discount_total() == usd("0")
    assert invoice.discount_total().currency == "USD"
    assert invoice.subtotal() == usd("150.00")
    assert invoice.tax_total() == usd("20.00")
    assert invoice.total() == usd("170.00")


def test_percentage_discount_comes_off_before_tax():
    _, invoice = _invoice(("100.00", "0.20"))
    invoice.apply_discount(PercentageDiscount("SPRING10", Decimal("10")))
    assert invoice.subtotal() == usd("100.00")
    assert invoice.discount_total() == usd("10.00")
    assert invoice.tax_total() == usd("18.00")
    assert invoice.total() == usd("108.00")


def test_fixed_discounts_stack_in_order_applied():
    _, invoice = _invoice(("200.00", "0"))
    first = FixedDiscount("REFERRAL", usd("5.00"))
    second = FixedDiscount("LOYALTY", usd("7.50"))
    invoice.apply_discount(first)
    invoice.apply_discount(second)
    assert invoice.discounts == (first, second)
    assert invoice.discount_total() == usd("12.50")
    assert invoice.total() == usd("187.50")


def test_percentage_is_taken_from_the_full_subtotal():
    _, fixed_first = _invoice(("200.00", "0"))
    fixed_first.apply_discount(FixedDiscount("CREDIT", usd("50.00")))
    fixed_first.apply_discount(PercentageDiscount("TEN", Decimal("10")))
    assert fixed_first.discount_total() == usd("70.00")
    assert fixed_first.total() == usd("130.00")

    _, percent_first = _invoice(("200.00", "0"))
    percent_first.apply_discount(PercentageDiscount("TEN", Decimal("10")))
    percent_first.apply_discount(FixedDiscount("CREDIT", usd("50.00")))
    assert percent_first.discount_total() == usd("70.00")


def test_code_rules_one_percentage_and_no_repeated_codes():
    _, invoice = _invoice(("100.00", "0.20"))
    invoice.apply_discount(PercentageDiscount("WELCOME", Decimal("10")))
    invoice.apply_discount(FixedDiscount("SAVE5", usd("5.00")))
    before = (invoice.discounts, invoice.total())

    with pytest.raises(DiscountError):
        invoice.apply_discount(PercentageDiscount("OTHER", Decimal("5")))
    with pytest.raises(DiscountError):
        invoice.apply_discount(FixedDiscount("save5", usd("1.00")))
    with pytest.raises(DiscountError):
        invoice.apply_discount(FixedDiscount("Welcome", usd("1.00")))

    assert (invoice.discounts, invoice.total()) == before
    assert issubclass(DiscountError, LedgerError)


def test_total_never_goes_below_zero():
    _, invoice = _invoice(("100.00", "0.20"))
    invoice.apply_discount(FixedDiscount("BIG", usd("500.00")))
    assert invoice.discount_total() == usd("100.00")
    assert invoice.tax_total() == usd("0.00")
    assert invoice.total() == usd("0.00")

    _, everything = _invoice(("80.00", "0.20"))
    everything.apply_discount(PercentageDiscount("FREE", Decimal("100")))
    everything.apply_discount(FixedDiscount("EXTRA", usd("10.00")))
    assert everything.discount_total() == usd("80.00")
    assert everything.total() == usd("0.00")


def test_percentage_part_and_tax_round_half_up():
    _, invoice = _invoice(("99.70", "0.20"))
    invoice.apply_discount(PercentageDiscount("FIVE", Decimal("5")))
    # 99.70 * 5% = 4.985 -> 4.99; tax 19.94 * 94.71 / 99.70 = 18.942 -> 18.94
    assert invoice.discount_total() == usd("4.99")
    assert invoice.tax_total() == usd("18.94")
    assert invoice.total() == usd("113.65")

    _, halves = _invoice(("10.00", "0.125"))
    halves.apply_discount(FixedDiscount("ONE", usd("1.00")))
    # tax 1.25 * 9.00 / 10.00 = 1.125 -> 1.13
    assert halves.tax_total() == usd("1.13")
    assert halves.total() == usd("10.13")


def test_tax_is_scaled_across_mixed_rates():
    _, invoice = _invoice(("100.00", "0.20"), ("50.00", "0"))
    invoice.apply_discount(PercentageDiscount("TEN", Decimal("10")))
    assert invoice.discount_total() == usd("15.00")
    assert invoice.tax_total() == usd("18.00")
    assert invoice.total() == usd("153.00")


def test_invalid_discounts_are_rejected():
    for percent in ("0", "-5", "100.01", "150"):
        with pytest.raises(DiscountError):
            PercentageDiscount("BAD", Decimal(percent))
    PercentageDiscount("ALL", Decimal("100"))
    for amount in ("0", "-1.00"):
        with pytest.raises(DiscountError):
            FixedDiscount("BAD", usd(amount))
    with pytest.raises(DiscountError):
        FixedDiscount("   ", usd("1.00"))
    with pytest.raises(DiscountError):
        PercentageDiscount("", Decimal("5"))

    _, invoice = _invoice(("100.00", "0"))
    with pytest.raises(CurrencyMismatchError):
        invoice.apply_discount(FixedDiscount("EURO", Money.of("5.00", "EUR")))
    assert invoice.discounts == ()
    assert invoice.total() == usd("100.00")


def test_remove_discount_by_code_ignoring_case():
    _, invoice = _invoice(("100.00", "0.20"))
    invoice.apply_discount(PercentageDiscount("Spring10", Decimal("10")))
    keep = FixedDiscount("CREDIT", usd("5.00"))
    invoice.apply_discount(keep)

    invoice.remove_discount("SPRING10")
    assert invoice.discounts == (keep,)
    assert invoice.discount_total() == usd("5.00")
    assert invoice.total() == usd("114.00")

    with pytest.raises(DiscountError):
        invoice.remove_discount("SPRING10")
    with pytest.raises(DiscountError):
        invoice.remove_discount("NEVER")
    assert invoice.discounts == (keep,)

    invoice.apply_discount(PercentageDiscount("SPRING10", Decimal("20")))
    assert invoice.discount_total() == usd("25.00")


def test_discounts_drive_balance_and_lock_after_payment():
    ledger, invoice = _invoice(("100.00", "0.20"))
    invoice.apply_discount(PercentageDiscount("TEN", Decimal("10")))
    ledger.record_payment(invoice.number, usd("108.00"), date(2025, 5, 2))
    assert invoice.balance_due() == usd("0.00")
    assert invoice.status is InvoiceStatus.PAID

    with pytest.raises(InvoiceStateError):
        invoice.apply_discount(FixedDiscount("LATE", usd("1.00")))
    with pytest.raises(InvoiceStateError):
        invoice.remove_discount("TEN")
    assert len(invoice.discounts) == 1
    assert invoice.total() == usd("108.00")


def test_void_invoice_discounts_cannot_change():
    _, invoice = _invoice(("100.00", "0"))
    invoice.apply_discount(FixedDiscount("CREDIT", usd("5.00")))
    invoice.void()
    with pytest.raises(InvoiceStateError):
        invoice.apply_discount(FixedDiscount("MORE", usd("1.00")))
    with pytest.raises(InvoiceStateError):
        invoice.remove_discount("CREDIT")
    assert invoice.discount_total() == usd("5.00")
