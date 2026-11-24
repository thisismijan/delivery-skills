"""Invoices and their line items.

Each line is rounded on its own: a line's net amount is quantity times unit
price rounded half-up to cents, and its tax is that net amount times the
line's tax rate, again rounded half-up to cents. Invoice subtotals and tax
totals are sums of those rounded figures, so the invoice always adds up to
what is printed on it.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from enum import Enum
from typing import Iterable

from ledgerlite.errors import CurrencyMismatchError, InvoiceStateError, PaymentError
from ledgerlite.money import Money, sum_money, to_decimal, validate_currency
from ledgerlite.payment import Payment


@dataclass(frozen=True)
class LineItem:
    """One billable line: a quantity of something at a unit price.

    ``tax_rate`` is a fraction, so ``Decimal("0.20")`` means 20%.
    """

    description: str
    quantity: Decimal
    unit_price: Money
    tax_rate: Decimal = Decimal("0")

    def __post_init__(self) -> None:
        object.__setattr__(self, "quantity", to_decimal(self.quantity))
        object.__setattr__(self, "tax_rate", to_decimal(self.tax_rate))
        if not self.description.strip():
            raise ValueError("a line item needs a description")
        if self.quantity <= 0:
            raise ValueError("quantity must be greater than zero")
        if self.unit_price.is_negative():
            raise ValueError("unit price cannot be negative")
        if not Decimal("0") <= self.tax_rate <= Decimal("1"):
            raise ValueError("tax rate is a fraction between 0 and 1, e.g. 0.20 for 20%")

    @property
    def currency(self) -> str:
        return self.unit_price.currency

    def net(self) -> Money:
        return (self.unit_price * self.quantity).rounded()

    def tax(self) -> Money:
        return (self.net() * self.tax_rate).rounded()

    def gross(self) -> Money:
        return self.net() + self.tax()


class InvoiceStatus(str, Enum):
    OPEN = "open"
    PARTIALLY_PAID = "partially_paid"
    PAID = "paid"
    VOID = "void"


class Invoice:
    """An invoice to one customer, in one currency.

    Lines can be changed until the first payment is recorded or the invoice
    is voided. Invoices are normally created through
    :meth:`ledgerlite.ledger.Ledger.create_invoice`, which assigns the number.
    """

    def __init__(
        self,
        number: str,
        customer_id: str,
        currency: str,
        issue_date: date,
        due_date: date,
        lines: Iterable[LineItem] = (),
    ) -> None:
        if due_date < issue_date:
            raise ValueError("an invoice cannot fall due before it is issued")
        self.number = number
        self.customer_id = customer_id
        self.currency = validate_currency(currency)
        self.issue_date = issue_date
        self.due_date = due_date
        self._lines: list[LineItem] = []
        self._payments: list[Payment] = []
        self._voided = False
        for line in lines:
            self.add_line(line)

    def __repr__(self) -> str:
        return f"Invoice({self.number!r}, customer={self.customer_id!r}, total={self.total()})"

    @property
    def lines(self) -> tuple[LineItem, ...]:
        return tuple(self._lines)

    @property
    def payments(self) -> tuple[Payment, ...]:
        return tuple(self._payments)

    @property
    def voided(self) -> bool:
        return self._voided

    def _require_editable(self) -> None:
        if self._voided:
            raise InvoiceStateError(f"invoice {self.number} is void")
        if self._payments:
            raise InvoiceStateError(
                f"invoice {self.number} has payments recorded and can no longer change"
            )

    def add_line(self, line: LineItem) -> None:
        self._require_editable()
        if line.currency != self.currency:
            raise CurrencyMismatchError(self.currency, line.currency)
        self._lines.append(line)

    def remove_line(self, index: int) -> LineItem:
        self._require_editable()
        try:
            return self._lines.pop(index)
        except IndexError:
            raise IndexError(f"invoice {self.number} has no line {index}") from None

    def subtotal(self) -> Money:
        return sum_money((line.net() for line in self._lines), self.currency)

    def tax_total(self) -> Money:
        return sum_money((line.tax() for line in self._lines), self.currency)

    def total(self) -> Money:
        return self.subtotal() + self.tax_total()

    def amount_paid(self) -> Money:
        return sum_money((payment.amount for payment in self._payments), self.currency)

    def balance_due(self) -> Money:
        return self.total() - self.amount_paid()

    def is_paid(self) -> bool:
        return self.status is InvoiceStatus.PAID

    @property
    def status(self) -> InvoiceStatus:
        if self._voided:
            return InvoiceStatus.VOID
        paid = self.amount_paid()
        if paid >= self.total():
            return InvoiceStatus.PAID
        if paid.is_positive():
            return InvoiceStatus.PARTIALLY_PAID
        return InvoiceStatus.OPEN

    def record_payment(self, payment: Payment) -> None:
        """Attach ``payment`` to this invoice after checking it fits."""
        if self._voided:
            raise InvoiceStateError(f"invoice {self.number} is void")
        if payment.invoice_number != self.number:
            raise PaymentError(
                f"payment {payment.payment_id} is for invoice {payment.invoice_number}, "
                f"not {self.number}"
            )
        if payment.amount.currency != self.currency:
            raise CurrencyMismatchError(self.currency, payment.amount.currency)
        if not payment.amount.is_positive():
            raise PaymentError("a payment must be greater than zero")
        if payment.amount > self.balance_due():
            raise PaymentError(
                f"payment of {payment.amount} is more than the {self.balance_due()} due "
                f"on invoice {self.number}"
            )
        if payment.received_on < self.issue_date:
            raise PaymentError("a payment cannot be received before the invoice is issued")
        self._payments.append(payment)

    def void(self) -> None:
        if self._voided:
            raise InvoiceStateError(f"invoice {self.number} is already void")
        if self._payments:
            raise InvoiceStateError(
                f"invoice {self.number} has payments recorded and cannot be voided"
            )
        self._voided = True
