"""Import invoice line items from CSV.

The file needs a header row with ``description``, ``quantity`` and
``unit_price`` columns, and may have a ``tax_rate`` column. Header names are
matched ignoring case and surrounding spaces. A tax rate is either a fraction
(``0.2``) or a percentage (``20%``); an empty cell means no tax. Blank rows
are skipped. Unit prices may use a thousands separator (``"1,200.00"``).
"""

from __future__ import annotations

import csv
import io
from decimal import Decimal

from ledgerlite.errors import CsvImportError
from ledgerlite.invoice import Invoice, LineItem
from ledgerlite.money import Money, to_decimal

REQUIRED_COLUMNS = ("description", "quantity", "unit_price")
OPTIONAL_COLUMNS = ("tax_rate",)


def parse_tax_rate(raw: str) -> Decimal:
    text = raw.strip()
    if not text:
        return Decimal("0")
    if text.endswith("%"):
        return to_decimal(text[:-1]) / Decimal("100")
    return to_decimal(text)


def _parse_amount(raw: str) -> Decimal:
    return to_decimal(raw.replace(",", "").strip())


def _read_header(reader: csv.DictReader) -> list[str]:
    if reader.fieldnames is None:
        raise CsvImportError(1, "the file is empty")
    header = [name.strip().lower() for name in reader.fieldnames]
    missing = [column for column in REQUIRED_COLUMNS if column not in header]
    if missing:
        raise CsvImportError(1, f"missing column(s): {', '.join(missing)}")
    unknown = [c for c in header if c not in REQUIRED_COLUMNS + OPTIONAL_COLUMNS]
    if unknown:
        raise CsvImportError(1, f"unknown column(s): {', '.join(unknown)}")
    if len(set(header)) != len(header):
        raise CsvImportError(1, "a column appears more than once")
    return header


def parse_line_items(text: str, currency: str) -> list[LineItem]:
    """Read every line item in ``text``, priced in ``currency``.

    Raises :class:`CsvImportError` naming the first bad line. Nothing is
    returned unless the whole file is valid.
    """
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
    header = _read_header(reader)
    reader.fieldnames = header

    items: list[LineItem] = []
    for row in reader:
        line = reader.line_num
        if None in row:
            raise CsvImportError(line, "the row has more cells than the header")
        cells = {key: (value or "").strip() for key, value in row.items()}
        if not any(cells.values()):
            continue
        try:
            item = LineItem(
                description=cells["description"],
                quantity=to_decimal(cells["quantity"]),
                unit_price=Money(_parse_amount(cells["unit_price"]), currency),
                tax_rate=parse_tax_rate(cells.get("tax_rate", "")),
            )
        except (ValueError, TypeError) as exc:
            raise CsvImportError(line, str(exc)) from exc
        items.append(item)
    return items


def import_line_items(invoice: Invoice, text: str) -> int:
    """Add every line in ``text`` to ``invoice``; returns how many were added.

    The file is fully parsed before any line is added, so a bad file leaves
    the invoice unchanged.
    """
    items = parse_line_items(text, invoice.currency)
    for item in items:
        invoice.add_line(item)
    return len(items)
