from decimal import Decimal

import pytest

from ledgerlite import CurrencyMismatchError, Money
from ledgerlite.money import round_half_up, sum_money, to_decimal


def test_amounts_are_kept_exact_until_rounded():
    third = Money.of("10", "USD") * Decimal("0.3333")
    assert third.amount == Decimal("3.3330")
    assert third.rounded() == Money.of("3.33", "USD")


def test_rounding_is_half_up():
    assert round_half_up(Decimal("2.345")) == Decimal("2.35")
    assert round_half_up(Decimal("2.355")) == Decimal("2.36")
    assert round_half_up(Decimal("-2.345")) == Decimal("-2.35")


def test_adding_different_currencies_fails():
    with pytest.raises(CurrencyMismatchError) as caught:
        Money.of("1", "USD") + Money.of("1", "EUR")
    assert caught.value.expected == "USD"
    assert caught.value.actual == "EUR"


def test_floats_are_refused():
    with pytest.raises(TypeError):
        Money.of(0.1, "USD")  # type: ignore[arg-type]


def test_currency_code_is_validated():
    with pytest.raises(ValueError):
        Money.of("1", "usd")


def test_comparison_and_equality():
    assert Money.of("10.0", "USD") == Money.of("10.00", "USD")
    assert Money.of("9.99", "USD") < Money.of("10", "USD")
    assert Money.of("10", "USD") != Money.of("10", "EUR")


def test_sum_of_nothing_is_zero_in_the_given_currency():
    assert sum_money([], "GBP") == Money.zero("GBP")


def test_to_decimal_rejects_garbage():
    with pytest.raises(ValueError):
        to_decimal("twelve")


def test_string_form_has_two_places_and_separators():
    assert str(Money.of("1234.5", "EUR")) == "EUR 1,234.50"
