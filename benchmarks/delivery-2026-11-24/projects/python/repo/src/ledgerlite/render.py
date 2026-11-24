"""Plain-text rendering of an invoice, for email bodies and previews."""

from __future__ import annotations

from ledgerlite.customer import Customer
from ledgerlite.invoice import Invoice
from ledgerlite.money import Money

_WIDTH = 64


def _amount(money: Money) -> str:
    return f"{money.rounded().amount:,.2f}"


def _row(label: str, value: str) -> str:
    return f"{label:<{_WIDTH - 16}}{value:>16}"


def render_invoice(invoice: Invoice, customer: Customer) -> str:
    """Render ``invoice`` as fixed-width text addressed to ``customer``."""
    lines = [
        f"Invoice {invoice.number}",
        f"Bill to: {customer.name}",
        f"Issued: {invoice.issue_date.isoformat()}    Due: {invoice.due_date.isoformat()}",
        f"Currency: {invoice.currency}",
        "-" * _WIDTH,
    ]
    for item in invoice.lines:
        label = f"{item.description} x {item.quantity.normalize():f}"
        lines.append(_row(label, _amount(item.net())))
    lines.append("-" * _WIDTH)
    lines.append(_row("Subtotal", _amount(invoice.subtotal())))
    lines.append(_row("Tax", _amount(invoice.tax_total())))
    lines.append(_row("Total", _amount(invoice.total())))
    if invoice.payments:
        lines.append(_row("Paid", _amount(invoice.amount_paid())))
        lines.append(_row("Balance due", _amount(invoice.balance_due())))
    if invoice.voided:
        lines.append("VOID")
    return "\n".join(lines) + "\n"
