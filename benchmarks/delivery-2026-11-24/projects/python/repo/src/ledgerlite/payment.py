"""Payments received against invoices."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from ledgerlite.money import Money

PAYMENT_METHODS = ("bank_transfer", "card", "cash", "cheque")


@dataclass(frozen=True)
class Payment:
    """Money received for one invoice on one day."""

    payment_id: str
    invoice_number: str
    amount: Money
    received_on: date
    method: str = "bank_transfer"
    reference: str | None = None

    def __post_init__(self) -> None:
        if self.method not in PAYMENT_METHODS:
            raise ValueError(
                f"unknown payment method {self.method!r}; "
                f"expected one of {', '.join(PAYMENT_METHODS)}"
            )
