from datetime import date
from decimal import Decimal

import pytest

from ledgerlite import Customer, Ledger, LineItem

from support import usd


@pytest.fixture
def ledger() -> Ledger:
    book = Ledger()
    book.add_customer(Customer("acme", "Acme Corp", currency="USD", payment_terms_days=30))
    book.add_customer(Customer("blue", "Blue Fin Studio", currency="EUR", payment_terms_days=14))
    return book


@pytest.fixture
def design_line() -> LineItem:
    return LineItem("Design work", Decimal("10"), usd("85.00"), Decimal("0.20"))


@pytest.fixture
def issued(ledger: Ledger, design_line: LineItem):
    return ledger.create_invoice("acme", date(2025, 3, 1), [design_line])
