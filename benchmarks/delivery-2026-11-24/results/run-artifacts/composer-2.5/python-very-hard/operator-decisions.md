# Operator decisions (benchmark)

## Test seam approval (step 5a)

**Question:** Approve the proposed test seams before authoring OpenSpec artifacts?

**Proposed seams:** Pytest unit tests in `tests/` calling `ledgerlite.dates.add_months`, `ledgerlite.recurring.RecurringSchedule`, and `ledgerlite.recurring.RecurringBiller` against the in-memory `Ledger`, using the existing `tests/support.py` fixtures pattern.

**Answer:** Approved (default: highest stable public seam, fewest seams for full scenario coverage; no controlled fakes required beyond the in-memory ledger already used by invoice tests).