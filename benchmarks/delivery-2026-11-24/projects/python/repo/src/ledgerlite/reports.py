"""Reports over a ledger."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from ledgerlite.invoice import InvoiceStatus
from ledgerlite.ledger import Ledger
from ledgerlite.money import Money, validate_currency


@dataclass(frozen=True)
class OutstandingBalance:
    """What one customer still owes in one currency."""

    customer_id: str
    customer_name: str
    currency: str
    balance: Money
    open_invoices: int


def outstanding_balances(ledger: Ledger) -> list[OutstandingBalance]:
    """Unpaid balances per customer and currency, ignoring void invoices.

    Customers who owe nothing are left out. Rows are ordered by customer
    name (ignoring case), then currency.
    """
    totals: dict[tuple[str, str], tuple[Money, int]] = {}
    for invoice in ledger.invoices:
        if invoice.status in (InvoiceStatus.VOID, InvoiceStatus.PAID):
            continue
        key = (invoice.customer_id, invoice.currency)
        balance, count = totals.get(key, (Money.zero(invoice.currency), 0))
        totals[key] = (balance + invoice.balance_due(), count + 1)

    rows = []
    for (customer_id, currency), (balance, count) in totals.items():
        customer = ledger.customer(customer_id)
        rows.append(OutstandingBalance(customer_id, customer.name, currency, balance, count))
    rows.sort(key=lambda row: (row.customer_name.casefold(), row.currency))
    return rows


def payments_by_month(ledger: Ledger, year: int, currency: str) -> dict[int, Money]:
    """Cash received in ``currency`` in each month of ``year``.

    Every month from 1 to 12 is present. Payments in other currencies are
    not included.
    """
    validate_currency(currency)
    totals = {month: Money.zero(currency) for month in range(1, 13)}
    for payment in ledger.payments:
        if payment.received_on.year == year and payment.amount.currency == currency:
            month = payment.received_on.month
            totals[month] = totals[month] + payment.amount
    return totals


@dataclass(frozen=True)
class StatementLine:
    """One entry on a customer statement.

    ``amount`` is positive for an invoice and negative for a payment;
    ``balance`` is the running balance after the entry.
    """

    on: date
    kind: str
    reference: str
    amount: Money
    balance: Money


def customer_statement(ledger: Ledger, customer_id: str, currency: str) -> list[StatementLine]:
    """Invoices and payments for one customer in one currency, oldest first.

    Void invoices are left out. On the same day, invoices come before
    payments; otherwise entries keep the order they were recorded in.
    """
    validate_currency(currency)
    entries: list[tuple[date, int, int, str, str, Money]] = []
    sequence = 0
    for invoice in ledger.invoices_for(customer_id):
        if invoice.voided or invoice.currency != currency:
            continue
        entries.append((invoice.issue_date, 0, sequence, "invoice", invoice.number, invoice.total()))
        sequence += 1
        for payment in invoice.payments:
            entries.append(
                (payment.received_on, 1, sequence, "payment", payment.payment_id, -payment.amount)
            )
            sequence += 1
    entries.sort(key=lambda entry: entry[:3])

    lines = []
    balance = Money.zero(currency)
    for on, _, _, kind, reference, amount in entries:
        balance = balance + amount
        lines.append(StatementLine(on, kind, reference, amount, balance))
    return lines
