"""The ledger: the customers, invoices, and payments of one business."""

from __future__ import annotations

from datetime import date
from typing import Iterable

from ledgerlite.customer import Customer
from ledgerlite.errors import DuplicateCustomerError, UnknownCustomerError, UnknownInvoiceError
from ledgerlite.invoice import Invoice, LineItem
from ledgerlite.money import Money
from ledgerlite.payment import Payment


class Ledger:
    """In-memory book of customers, invoices, and payments.

    Invoice numbers are assigned in sequence (``INV-0001``, ``INV-0002``, ...)
    and payment ids likewise (``PAY-0001``, ...). Lookups preserve the order
    in which things were added.
    """

    def __init__(self, invoice_prefix: str = "INV-", payment_prefix: str = "PAY-") -> None:
        self._invoice_prefix = invoice_prefix
        self._payment_prefix = payment_prefix
        self._customers: dict[str, Customer] = {}
        self._invoices: dict[str, Invoice] = {}
        self._payments: list[Payment] = []
        self._next_invoice = 1
        self._next_payment = 1

    # Customers

    def add_customer(self, customer: Customer) -> Customer:
        if customer.customer_id in self._customers:
            raise DuplicateCustomerError(customer.customer_id)
        self._customers[customer.customer_id] = customer
        return customer

    def customer(self, customer_id: str) -> Customer:
        try:
            return self._customers[customer_id]
        except KeyError:
            raise UnknownCustomerError(customer_id) from None

    @property
    def customers(self) -> tuple[Customer, ...]:
        return tuple(self._customers.values())

    # Invoices

    def create_invoice(
        self,
        customer_id: str,
        issue_date: date,
        lines: Iterable[LineItem] = (),
        *,
        due_date: date | None = None,
        currency: str | None = None,
    ) -> Invoice:
        """Create and store an invoice for ``customer_id``.

        The currency defaults to the customer's and the due date to the issue
        date plus the customer's payment terms.
        """
        customer = self.customer(customer_id)
        number = f"{self._invoice_prefix}{self._next_invoice:04d}"
        invoice = Invoice(
            number=number,
            customer_id=customer.customer_id,
            currency=currency or customer.currency,
            issue_date=issue_date,
            due_date=due_date or customer.due_date_for(issue_date),
            lines=lines,
        )
        self._invoices[number] = invoice
        self._next_invoice += 1
        return invoice

    def invoice(self, number: str) -> Invoice:
        try:
            return self._invoices[number]
        except KeyError:
            raise UnknownInvoiceError(number) from None

    @property
    def invoices(self) -> tuple[Invoice, ...]:
        return tuple(self._invoices.values())

    def invoices_for(self, customer_id: str) -> list[Invoice]:
        self.customer(customer_id)
        return [inv for inv in self._invoices.values() if inv.customer_id == customer_id]

    # Payments

    def record_payment(
        self,
        invoice_number: str,
        amount: Money,
        received_on: date,
        method: str = "bank_transfer",
        reference: str | None = None,
    ) -> Payment:
        invoice = self.invoice(invoice_number)
        payment = Payment(
            payment_id=f"{self._payment_prefix}{self._next_payment:04d}",
            invoice_number=invoice.number,
            amount=amount,
            received_on=received_on,
            method=method,
            reference=reference,
        )
        invoice.record_payment(payment)
        self._payments.append(payment)
        self._next_payment += 1
        return payment

    @property
    def payments(self) -> tuple[Payment, ...]:
        return tuple(self._payments)

    def payments_between(self, start: date, end: date) -> list[Payment]:
        """Payments received from ``start`` to ``end``, both days included."""
        return [p for p in self._payments if start <= p.received_on <= end]
