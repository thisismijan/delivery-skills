# Operator decisions

No human operator is available in this benchmark. Decisions are made as a
careful operator would, taking the skill's recommended or default option and
never widening scope.

## Decision 1 — Test seam approval (step 5a)

The skill asks the operator to approve the test seams before any OpenSpec
artifact is authored. The derived seams are:

1. **`RateTable` public API** (`ledgerlite/fx.py`): constructor validation,
   `add_rate` validation and replacement, `rate_for` latest-on-or-before
   lookup with base-currency short-circuit and `MissingRateError`, and
   `convert` rounding half-up to cents with `MissingRateError`. This is the
   highest stable public seam for the rate table and conversion behaviour; it
   catches the rate-table logic, half-up rounding, and the error attributes,
   and misses only the integration with the ledger.
2. **`monthly_revenue`** (`ledgerlite/reports.py`): exercised with a real
   `Ledger` and a real `RateTable`. This is the highest stable public seam for
   the report; it catches month filtering, per-customer grouping, ordering by
   total then customer id, the report total, payment counts, empty-month
   behaviour, `ValueError` for an out-of-range month, and propagation of
   `MissingRateError` instead of a partial report.

No system boundary needs a controlled fake: both components are in-memory and
the report's only external dependency is the `RateTable`, which is itself a
seam under test.

**Question:** Approve these seams?
**Answer:** Yes, approve as proposed (the recommended set). No fake is needed.
