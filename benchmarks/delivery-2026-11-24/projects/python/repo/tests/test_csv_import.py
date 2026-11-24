from datetime import date
from decimal import Decimal

import pytest

from ledgerlite import CsvImportError
from ledgerlite.csv_import import import_line_items, parse_line_items

from support import usd


def test_parses_rows_with_percent_and_fraction_tax():
    text = (
        "Description,Quantity,Unit_Price,Tax_Rate\n"
        "Design,10,85.00,20%\n"
        'Hosting,1,"1,200.00",0.1\n'
        "Domain,1,15,\n"
    )
    items = parse_line_items(text, "USD")
    assert [item.description for item in items] == ["Design", "Hosting", "Domain"]
    assert items[0].tax_rate == Decimal("0.2")
    assert items[1].unit_price == usd("1200.00")
    assert items[2].tax_rate == Decimal("0")


def test_blank_rows_are_skipped():
    text = "description,quantity,unit_price\n\nCall,1,50\n,,\n"
    assert len(parse_line_items(text, "USD")) == 1


def test_missing_column_is_reported_on_line_one():
    with pytest.raises(CsvImportError) as caught:
        parse_line_items("description,unit_price\nCall,50\n", "USD")
    assert caught.value.line == 1


def test_bad_row_names_its_line():
    text = "description,quantity,unit_price\nCall,1,50\nWorkshop,zero,100\n"
    with pytest.raises(CsvImportError) as caught:
        parse_line_items(text, "USD")
    assert caught.value.line == 3


def test_import_is_all_or_nothing(ledger):
    invoice = ledger.create_invoice("acme", date(2025, 5, 1))
    with pytest.raises(CsvImportError):
        import_line_items(invoice, "description,quantity,unit_price\nA,1,10\nB,-1,10\n")
    assert invoice.lines == ()
    assert import_line_items(invoice, "description,quantity,unit_price\nA,2,10\n") == 1
    assert invoice.total() == usd("20.00")
