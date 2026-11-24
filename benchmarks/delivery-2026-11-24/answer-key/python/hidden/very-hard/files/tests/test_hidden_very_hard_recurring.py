from datetime import date, timedelta
from decimal import Decimal

import pytest

from ledgerlite import Customer, Ledger, Money
from ledgerlite.dates import add_months
from ledgerlite.errors import LedgerError, ScheduleError
from ledgerlite.recurring import BillingPeriod, RecurringBiller, RecurringSchedule


def usd(amount: str) -> Money:
    return Money.of(amount, "USD")


def _ledger() -> Ledger:
    ledger = Ledger()
    ledger.add_customer(Customer("acme", "Acme Corp", currency="USD", payment_terms_days=14))
    return ledger


def _schedule(anchor: date, amount: str = "100.00", schedule_id: str = "acme-hosting", **kw):
    return RecurringSchedule(
        schedule_id, "acme", kw.pop("description", "Hosting"), anchor, usd(amount), **kw
    )


def _lines(invoice):
    return [(line.description, line.unit_price) for line in invoice.lines]


# Month arithmetic


def test_add_months_clamps_to_the_end_of_shorter_months():
    assert add_months(date(2025, 1, 31), 1) == date(2025, 2, 28)
    assert add_months(date(2024, 1, 31), 1) == date(2024, 2, 29)
    assert add_months(date(2025, 1, 31), 3) == date(2025, 4, 30)
    assert add_months(date(2025, 1, 30), 1) == date(2025, 2, 28)
    assert add_months(date(2025, 1, 31), 2) == date(2025, 3, 31)


def test_add_months_keeps_the_day_rolls_the_year_and_goes_back():
    assert add_months(date(2025, 2, 28), 1) == date(2025, 3, 28)
    assert add_months(date(2025, 12, 15), 1) == date(2026, 1, 15)
    assert add_months(date(2025, 11, 30), 3) == date(2026, 2, 28)
    assert add_months(date(2025, 6, 15), 0) == date(2025, 6, 15)
    assert add_months(date(2024, 2, 29), 12) == date(2025, 2, 28)
    assert add_months(date(2025, 3, 31), -1) == date(2025, 2, 28)
    assert add_months(date(2025, 1, 31), -2) == date(2024, 11, 30)
    assert add_months(date(2025, 1, 15), -13) == date(2023, 12, 15)


# Billing periods


def test_period_starts_go_back_to_the_anchor_day():
    schedule = _schedule(date(2025, 1, 31))
    starts = [schedule.period(k).start for k in range(5)]
    assert starts == [
        date(2025, 1, 31),
        date(2025, 2, 28),
        date(2025, 3, 31),
        date(2025, 4, 30),
        date(2025, 5, 31),
    ]
    with pytest.raises(ValueError):
        schedule.period(-1)


def test_period_ends_the_day_before_the_next_start():
    schedule = _schedule(date(2025, 1, 31))
    assert schedule.period(0) == BillingPeriod(date(2025, 1, 31), date(2025, 2, 27))
    assert schedule.period(0).days == 28
    assert schedule.period(1) == BillingPeriod(date(2025, 2, 28), date(2025, 3, 30))
    assert schedule.period(1).days == 31
    assert schedule.period(3) == BillingPeriod(date(2025, 4, 30), date(2025, 5, 30))
    assert schedule.period(3).days == 31


def test_leap_year_periods():
    schedule = _schedule(date(2024, 1, 31))
    assert schedule.period(0) == BillingPeriod(date(2024, 1, 31), date(2024, 2, 28))
    assert schedule.period(0).days == 29
    assert schedule.period(1) == BillingPeriod(date(2024, 2, 29), date(2024, 3, 30))


def test_periods_are_selected_by_start_date():
    schedule = _schedule(date(2025, 1, 15))
    starts = [p.start for p in schedule.periods(date(2025, 2, 15), date(2025, 4, 15))]
    assert starts == [date(2025, 2, 15), date(2025, 3, 15), date(2025, 4, 15)]
    inner = schedule.periods(date(2025, 2, 16), date(2025, 4, 14))
    assert inner == [BillingPeriod(date(2025, 3, 15), date(2025, 4, 14))]
    assert schedule.periods(date(2024, 1, 1), date(2025, 1, 14)) == []
    assert [p.start for p in schedule.periods(date(2024, 1, 1), date(2025, 1, 15))] == [
        date(2025, 1, 15)
    ]
    with pytest.raises(ValueError):
        schedule.periods(date(2025, 3, 1), date(2025, 2, 28))


# Plan amounts


def test_amount_on_uses_the_latest_change_and_same_day_replaces():
    schedule = _schedule(date(2025, 1, 1))
    schedule.change_amount(date(2025, 3, 10), usd("150.00"))
    schedule.change_amount(date(2025, 3, 10), usd("200.00"))
    schedule.change_amount(date(2025, 2, 1), usd("120.00"))
    assert schedule.amount_on(date(2025, 1, 31)) == usd("100.00")
    assert schedule.amount_on(date(2025, 2, 1)) == usd("120.00")
    assert schedule.amount_on(date(2025, 3, 9)) == usd("120.00")
    assert schedule.amount_on(date(2025, 3, 10)) == usd("200.00")
    assert schedule.amount_on(date(2026, 1, 1)) == usd("200.00")


def test_schedule_validation():
    with pytest.raises(ScheduleError):
        _schedule(date(2025, 1, 1), amount="0")
    with pytest.raises(ScheduleError):
        _schedule(date(2025, 1, 10), ends_on=date(2025, 1, 9))
    assert _schedule(date(2025, 1, 10), ends_on=date(2025, 1, 10)).ends_on == date(2025, 1, 10)
    schedule = _schedule(date(2025, 1, 10))
    with pytest.raises(ScheduleError):
        schedule.change_amount(date(2025, 1, 9), usd("150.00"))
    with pytest.raises(ScheduleError):
        schedule.change_amount(date(2025, 2, 1), Money.of("150.00", "EUR"))
    with pytest.raises(ScheduleError):
        schedule.change_amount(date(2025, 2, 1), usd("-5.00"))
    with pytest.raises(ScheduleError):
        schedule.change_amount(date(2025, 2, 1), usd("0"))
    assert schedule.amount_on(date(2025, 6, 1)) == usd("100.00")
    assert issubclass(ScheduleError, LedgerError)


# Generating invoices


def test_generates_one_invoice_per_period():
    ledger = _ledger()
    schedule = _schedule(
        date(2025, 1, 31), "500.00", description="Retainer", tax_rate=Decimal("0.20")
    )
    invoices = RecurringBiller(ledger).generate(schedule, date(2025, 1, 1), date(2025, 3, 31))

    assert [inv.issue_date for inv in invoices] == [
        date(2025, 1, 31),
        date(2025, 2, 28),
        date(2025, 3, 31),
    ]
    assert list(ledger.invoices) == invoices
    for invoice in invoices:
        assert invoice.customer_id == "acme"
        assert invoice.currency == "USD"
        assert invoice.due_date == invoice.issue_date + timedelta(days=14)
        (line,) = invoice.lines
        assert line.quantity == Decimal("1")
        assert line.unit_price == usd("500.00")
        assert line.tax_rate == Decimal("0.20")
        assert invoice.total() == usd("600.00")
    assert _lines(invoices[0]) == [("Retainer 2025-01-31 to 2025-02-27", usd("500.00"))]
    assert _lines(invoices[1]) == [("Retainer 2025-02-28 to 2025-03-30", usd("500.00"))]


def test_only_periods_starting_in_the_range_are_generated():
    ledger = _ledger()
    schedule = _schedule(date(2025, 1, 15))
    biller = RecurringBiller(ledger)
    invoices = biller.generate(schedule, date(2025, 1, 20), date(2025, 3, 10))
    assert [inv.issue_date for inv in invoices] == [date(2025, 2, 15)]
    assert biller.generate(schedule, date(2024, 1, 1), date(2025, 1, 14)) == []
    with pytest.raises(ValueError):
        biller.generate(schedule, date(2025, 3, 1), date(2025, 2, 1))
    assert len(ledger.invoices) == 1


def test_mid_period_change_is_prorated_by_day():
    ledger = _ledger()
    schedule = _schedule(date(2025, 1, 1))
    schedule.change_amount(date(2025, 1, 11), usd("200.00"))
    jan, feb = RecurringBiller(ledger).generate(schedule, date(2025, 1, 1), date(2025, 2, 1))
    # 100 * 10/31 = 32.258..., 200 * 21/31 = 135.483...
    assert _lines(jan) == [
        ("Hosting 2025-01-01 to 2025-01-10", usd("32.26")),
        ("Hosting 2025-01-11 to 2025-01-31", usd("135.48")),
    ]
    assert all(line.quantity == Decimal("1") for line in jan.lines)
    assert _lines(feb) == [("Hosting 2025-02-01 to 2025-02-28", usd("200.00"))]


def test_each_prorated_part_rounds_half_up():
    ledger = _ledger()
    schedule = _schedule(date(2025, 2, 1), "98.70")
    schedule.change_amount(date(2025, 2, 2), usd("140.00"))
    (invoice,) = RecurringBiller(ledger).generate(schedule, date(2025, 2, 1), date(2025, 2, 1))
    # 98.70 * 1/28 = 3.525 -> 3.53; 140.00 * 27/28 = 135.00
    assert _lines(invoice) == [
        ("Hosting 2025-02-01 to 2025-02-01", usd("3.53")),
        ("Hosting 2025-02-02 to 2025-02-28", usd("135.00")),
    ]


def test_change_on_a_period_start_is_not_prorated():
    ledger = _ledger()
    schedule = _schedule(date(2025, 1, 31))
    schedule.change_amount(date(2025, 2, 28), usd("250.00"))
    first, second = RecurringBiller(ledger).generate(schedule, date(2025, 1, 31), date(2025, 2, 28))
    assert _lines(first) == [("Hosting 2025-01-31 to 2025-02-27", usd("100.00"))]
    assert _lines(second) == [("Hosting 2025-02-28 to 2025-03-30", usd("250.00"))]


def test_two_changes_in_one_period_make_three_parts():
    ledger = _ledger()
    schedule = _schedule(date(2025, 3, 1), "31.00")
    schedule.change_amount(date(2025, 3, 21), usd("93.00"))
    schedule.change_amount(date(2025, 3, 11), usd("62.00"))
    (invoice,) = RecurringBiller(ledger).generate(schedule, date(2025, 3, 1), date(2025, 3, 31))
    assert _lines(invoice) == [
        ("Hosting 2025-03-01 to 2025-03-10", usd("10.00")),
        ("Hosting 2025-03-11 to 2025-03-20", usd("20.00")),
        ("Hosting 2025-03-21 to 2025-03-31", usd("33.00")),
    ]


def test_only_next_door_parts_with_the_same_amount_merge():
    ledger = _ledger()
    unchanged = _schedule(date(2025, 1, 1), schedule_id="same")
    unchanged.change_amount(date(2025, 1, 11), usd("100.00"))
    (invoice,) = RecurringBiller(ledger).generate(unchanged, date(2025, 1, 1), date(2025, 1, 1))
    assert _lines(invoice) == [("Hosting 2025-01-01 to 2025-01-31", usd("100.00"))]

    there_and_back = _schedule(date(2025, 1, 1), schedule_id="bump")
    there_and_back.change_amount(date(2025, 1, 11), usd("200.00"))
    there_and_back.change_amount(date(2025, 1, 21), usd("100.00"))
    (bumped,) = RecurringBiller(ledger).generate(there_and_back, date(2025, 1, 1), date(2025, 1, 1))
    assert _lines(bumped) == [
        ("Hosting 2025-01-01 to 2025-01-10", usd("32.26")),
        ("Hosting 2025-01-11 to 2025-01-20", usd("64.52")),
        ("Hosting 2025-01-21 to 2025-01-31", usd("35.48")),
    ]


def test_final_period_is_cut_at_ends_on_but_shares_the_full_period():
    schedule = _schedule(date(2025, 1, 1), "310.00", ends_on=date(2025, 3, 10))
    assert schedule.periods(date(2025, 1, 1), date(2025, 12, 31)) == [
        BillingPeriod(date(2025, 1, 1), date(2025, 1, 31)),
        BillingPeriod(date(2025, 2, 1), date(2025, 2, 28)),
        BillingPeriod(date(2025, 3, 1), date(2025, 3, 31)),
    ]
    assert schedule.period(2).days == 31
    with pytest.raises(ValueError):
        schedule.period(3)

    ledger = _ledger()
    jan, feb, mar = RecurringBiller(ledger).generate(schedule, date(2025, 1, 1), date(2025, 12, 31))
    assert _lines(feb) == [("Hosting 2025-02-01 to 2025-02-28", usd("310.00"))]
    # 310.00 * 10/31
    assert _lines(mar) == [("Hosting 2025-03-01 to 2025-03-10", usd("100.00"))]

    on_period_end = _schedule(date(2025, 1, 1), "310.00", schedule_id="b", ends_on=date(2025, 2, 28))
    invoices = RecurringBiller(ledger).generate(on_period_end, date(2025, 1, 1), date(2025, 12, 31))
    assert _lines(invoices[-1]) == [("Hosting 2025-02-01 to 2025-02-28", usd("310.00"))]
    assert len(invoices) == 2

    on_period_start = _schedule(date(2025, 1, 1), "310.00", schedule_id="c", ends_on=date(2025, 3, 1))
    invoices = RecurringBiller(ledger).generate(on_period_start, date(2025, 3, 1), date(2025, 12, 31))
    assert [_lines(inv) for inv in invoices] == [[("Hosting 2025-03-01 to 2025-03-01", usd("10.00"))]]


def test_change_inside_a_final_period_that_ends_early():
    schedule = _schedule(date(2025, 4, 1), "300.00", ends_on=date(2025, 4, 20))
    schedule.change_amount(date(2025, 4, 11), usd("600.00"))
    schedule.change_amount(date(2025, 4, 25), usd("900.00"))
    ledger = _ledger()
    (invoice,) = RecurringBiller(ledger).generate(schedule, date(2025, 1, 1), date(2025, 12, 31))
    # shares of the 30-day April period: 300 * 10/30 and 600 * 10/30
    assert _lines(invoice) == [
        ("Hosting 2025-04-01 to 2025-04-10", usd("100.00")),
        ("Hosting 2025-04-11 to 2025-04-20", usd("200.00")),
    ]


# Idempotency


def test_rerunning_a_range_creates_nothing():
    ledger = _ledger()
    schedule = _schedule(date(2025, 1, 1))
    biller = RecurringBiller(ledger)
    assert len(biller.generate(schedule, date(2025, 1, 1), date(2025, 3, 31))) == 3
    assert biller.generate(schedule, date(2025, 1, 1), date(2025, 3, 31)) == []
    assert len(ledger.invoices) == 3


def test_overlapping_range_only_adds_new_periods():
    ledger = _ledger()
    schedule = _schedule(date(2025, 1, 31))
    biller = RecurringBiller(ledger)
    biller.generate(schedule, date(2025, 1, 1), date(2025, 2, 28))
    added = biller.generate(schedule, date(2025, 1, 1), date(2025, 4, 30))
    assert [inv.issue_date for inv in added] == [date(2025, 3, 31), date(2025, 4, 30)]
    assert len(ledger.invoices) == 4


def test_record_belongs_to_the_ledger_and_the_schedule_id():
    ledger = _ledger()
    RecurringBiller(ledger).generate(_schedule(date(2025, 1, 1)), date(2025, 1, 1), date(2025, 2, 1))

    rebuilt = _schedule(date(2025, 1, 1))
    assert RecurringBiller(ledger).generate(rebuilt, date(2025, 1, 1), date(2025, 2, 1)) == []
    assert len(ledger.invoices) == 2

    other_ledger = _ledger()
    fresh = RecurringBiller(other_ledger).generate(rebuilt, date(2025, 1, 1), date(2025, 2, 1))
    assert len(fresh) == 2


def test_schedules_with_different_ids_are_independent():
    ledger = _ledger()
    biller = RecurringBiller(ledger)
    hosting = _schedule(date(2025, 1, 1), schedule_id="acme-hosting")
    support = _schedule(date(2025, 1, 1), "40.00", schedule_id="acme-support", description="Support")
    assert len(biller.generate(hosting, date(2025, 1, 1), date(2025, 1, 31))) == 1
    (invoice,) = biller.generate(support, date(2025, 1, 1), date(2025, 1, 31))
    assert _lines(invoice) == [("Support 2025-01-01 to 2025-01-31", usd("40.00"))]
    assert len(ledger.invoices) == 2


def test_generated_period_is_not_regenerated_after_void_or_change():
    ledger = _ledger()
    schedule = _schedule(date(2025, 1, 1))
    biller = RecurringBiller(ledger)
    (january,) = biller.generate(schedule, date(2025, 1, 1), date(2025, 1, 1))
    january.void()
    schedule.change_amount(date(2025, 1, 16), usd("300.00"))

    assert biller.generate(schedule, date(2025, 1, 1), date(2025, 1, 31)) == []
    assert _lines(january) == [("Hosting 2025-01-01 to 2025-01-31", usd("100.00"))]
    assert len(ledger.invoices) == 1
