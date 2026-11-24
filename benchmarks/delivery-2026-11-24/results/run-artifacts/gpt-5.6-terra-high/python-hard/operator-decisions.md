# Operator decisions

## Test seams for LOCAL-1

Question: Approve the proposed smallest complete proof: direct pytest coverage of the public `RateTable` methods in a new `tests/test_fx.py`, and direct pytest coverage of `monthly_revenue` through the existing ledger fixtures in `tests/test_reports.py`?

Answer: Approved. These are the existing public library seams and cover rate selection, validation, conversion, monthly filtering, grouping, ordering, totals, and conversion failures without adding a new test interface.
