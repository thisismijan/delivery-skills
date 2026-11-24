# Operator decisions

## Decision 1: Step 5a — Test seam approval

**Stage / Step:** `/draft` Step 5a (Test seam decision)

**Question:** Approve the proposed test seams for `LOCAL-1` ("Monthly revenue report across currencies") before authoring the OpenSpec artifacts:
1. `ledgerlite.fx.RateTable` (with `ledgerlite.errors.MissingRateError`) — direct public seam for currency validation, rate registration/replacement, effective-date lookup, missing-rate error attributes, and half-up conversion rounding.
2. `ledgerlite.reports.monthly_revenue` (with `CustomerRevenue`, `MonthlyRevenueReport`, and real `Ledger` / `RateTable` instances, plus existing `ledgerlite.reports` functions for regression coverage) — public reporting seam for month filtering, per-payment conversion and rounding before summation, customer attribution and aggregation, deterministic ordering, empty-month output, invalid month validation, and fail-fast `MissingRateError` propagation.

No fakes or mocks are needed because all collaborators (`Ledger`, `Money`, `RateTable`) are deterministic in-memory domain objects with no external boundaries.

**Decision:** Approved as proposed (recommended minimal complete public seam set; stays strictly within ticket scope).
