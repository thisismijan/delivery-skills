"""Customers the business invoices."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from ledgerlite.money import validate_currency


@dataclass
class Customer:
    """A client of the business.

    ``currency`` is the currency the customer is normally invoiced in, and
    ``payment_terms_days`` how many days after issue an invoice falls due.
    """

    customer_id: str
    name: str
    currency: str = "USD"
    email: str | None = None
    payment_terms_days: int = 30

    def __post_init__(self) -> None:
        if not self.customer_id.strip():
            raise ValueError("a customer needs an id")
        if not self.name.strip():
            raise ValueError("a customer needs a name")
        validate_currency(self.currency)
        if self.payment_terms_days < 0:
            raise ValueError("payment terms cannot be negative")
        if self.email is not None and "@" not in self.email:
            raise ValueError(f"not an email address: {self.email!r}")

    def due_date_for(self, issue_date: date) -> date:
        """The due date of an invoice issued to this customer on ``issue_date``."""
        return issue_date + timedelta(days=self.payment_terms_days)
