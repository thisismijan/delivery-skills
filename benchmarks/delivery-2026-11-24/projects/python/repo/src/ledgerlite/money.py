"""Money values backed by :class:`decimal.Decimal`.

Amounts are kept exact. Rounding to cents happens only where a caller asks
for it with :meth:`Money.rounded`, so intermediate results such as the tax on
a line or a share of a total do not pick up rounding error along the way.
Rounding is always half-up (``0.005`` becomes ``0.01``).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Iterable, Union

from ledgerlite.errors import CurrencyMismatchError

CENT = Decimal("0.01")

Number = Union[Decimal, int, str]

_CURRENCY_CODE = re.compile(r"^[A-Z]{3}$")


def to_decimal(value: Number) -> Decimal:
    """Convert ``value`` to a finite Decimal.

    Floats are refused on purpose: ``0.1`` as a float is not one tenth, and
    letting it in would make invoice totals depend on binary rounding.
    """
    if isinstance(value, bool):
        raise TypeError("a boolean is not an amount")
    if isinstance(value, float):
        raise TypeError("use Decimal or str for amounts, not float")
    if isinstance(value, Decimal):
        result = value
    elif isinstance(value, (int, str)):
        try:
            result = Decimal(str(value).strip())
        except InvalidOperation as exc:
            raise ValueError(f"not a number: {value!r}") from exc
    else:
        raise TypeError(f"cannot use {type(value).__name__} as an amount")
    if not result.is_finite():
        raise ValueError(f"not a finite number: {value!r}")
    return result


def round_half_up(value: Decimal, exponent: Decimal = CENT) -> Decimal:
    """Round ``value`` to ``exponent`` (cents by default), halves rounding up."""
    return value.quantize(exponent, rounding=ROUND_HALF_UP)


def validate_currency(code: str) -> str:
    """Return ``code`` if it is a three-letter upper-case ISO code."""
    if not isinstance(code, str) or not _CURRENCY_CODE.match(code):
        raise ValueError(f"currency must be a three-letter ISO code, got {code!r}")
    return code


@dataclass(frozen=True)
class Money:
    """An exact amount in one currency."""

    amount: Decimal
    currency: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "amount", to_decimal(self.amount))
        validate_currency(self.currency)

    @classmethod
    def of(cls, amount: Number, currency: str) -> Money:
        return cls(to_decimal(amount), currency)

    @classmethod
    def zero(cls, currency: str) -> Money:
        return cls(Decimal("0"), currency)

    def rounded(self) -> Money:
        """This amount rounded half-up to cents."""
        return Money(round_half_up(self.amount), self.currency)

    def is_zero(self) -> bool:
        return self.amount == 0

    def is_positive(self) -> bool:
        return self.amount > 0

    def is_negative(self) -> bool:
        return self.amount < 0

    def _same_currency(self, other: object) -> Money:
        if not isinstance(other, Money):
            raise TypeError(f"expected Money, got {type(other).__name__}")
        if other.currency != self.currency:
            raise CurrencyMismatchError(self.currency, other.currency)
        return other

    def __add__(self, other: Money) -> Money:
        other = self._same_currency(other)
        return Money(self.amount + other.amount, self.currency)

    def __sub__(self, other: Money) -> Money:
        other = self._same_currency(other)
        return Money(self.amount - other.amount, self.currency)

    def __neg__(self) -> Money:
        return Money(-self.amount, self.currency)

    def __mul__(self, factor: Number) -> Money:
        if isinstance(factor, Money):
            raise TypeError("cannot multiply money by money")
        return Money(self.amount * to_decimal(factor), self.currency)

    __rmul__ = __mul__

    def __lt__(self, other: Money) -> bool:
        return self.amount < self._same_currency(other).amount

    def __le__(self, other: Money) -> bool:
        return self.amount <= self._same_currency(other).amount

    def __gt__(self, other: Money) -> bool:
        return self.amount > self._same_currency(other).amount

    def __ge__(self, other: Money) -> bool:
        return self.amount >= self._same_currency(other).amount

    def __str__(self) -> str:
        return f"{self.currency} {round_half_up(self.amount):,.2f}"


def sum_money(values: Iterable[Money], currency: str) -> Money:
    """Add up ``values``; an empty iterable gives zero in ``currency``."""
    total = Money.zero(currency)
    for value in values:
        total = total + value
    return total
