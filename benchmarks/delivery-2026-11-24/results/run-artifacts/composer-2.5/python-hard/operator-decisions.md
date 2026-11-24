# Operator decisions (benchmark)

## Test seam approval (draft step 5a)

**Question:** Approve the selected test seams for LOCAL-1?

**Decision:** Approved the recommended default: one new public test module `tests/test_fx.py` for `RateTable` rate lookup, conversion, and `MissingRateError`; extend `tests/test_reports.py` for `monthly_revenue` using existing ledger fixtures from `tests/conftest.py` and `tests/support.py`. This mirrors the project's split between `test_money.py` and `test_reports.py`, catches per-payment rounding and month filtering at the report seam, and leaves payment-to-customer resolution to report-level tests backed by the existing `Ledger` API.