"""Exceptions raised by ledgerlite.

Every error the library raises on purpose derives from :class:`LedgerError`,
so callers can catch the whole family in one place.
"""

from __future__ import annotations


class LedgerError(Exception):
    """Base class for every error ledgerlite raises deliberately."""


class CurrencyMismatchError(LedgerError):
    """Two amounts in different currencies were combined or compared."""

    def __init__(self, expected: str, actual: str) -> None:
        super().__init__(f"currency mismatch: expected {expected}, got {actual}")
        self.expected = expected
        self.actual = actual


class UnknownCustomerError(LedgerError):
    """A customer id was not found in the ledger."""

    def __init__(self, customer_id: str) -> None:
        super().__init__(f"no customer with id {customer_id!r}")
        self.customer_id = customer_id


class DuplicateCustomerError(LedgerError):
    """A customer with the same id is already in the ledger."""

    def __init__(self, customer_id: str) -> None:
        super().__init__(f"customer {customer_id!r} already exists")
        self.customer_id = customer_id


class UnknownInvoiceError(LedgerError):
    """An invoice number was not found in the ledger."""

    def __init__(self, number: str) -> None:
        super().__init__(f"no invoice numbered {number!r}")
        self.number = number


class InvoiceStateError(LedgerError):
    """The operation is not allowed in the invoice's current state."""


class PaymentError(LedgerError):
    """A payment could not be recorded against an invoice."""


class CsvImportError(LedgerError):
    """A CSV file of line items could not be read.

    ``line`` is the 1-based line number in the file where the problem was
    found; the header is line 1.
    """

    def __init__(self, line: int, message: str) -> None:
        super().__init__(f"line {line}: {message}")
        self.line = line
        self.message = message
