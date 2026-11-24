# Operator decisions

No operator decisions were required.
# Operator decisions

## Test seams

Question: Approve tests at the existing public Python API seams: focused `RateTable` tests through `ledgerlite.fx`, plus `monthly_revenue` report tests through the public `Ledger`, `Money`, and report APIs?

Answer: Approved. This is the smallest complete proof. `RateTable` tests catch currency and rate validation, replacement and latest-prior-date lookup, base-currency identity, missing-rate details, and per-payment half-up conversion; they do not catch customer attribution or monthly aggregation. `monthly_revenue` tests catch inclusive month filtering before lookups, per-payment conversion and rounding, invoice-to-customer attribution, row and report totals, payment counts, ordering and tie-breaking, empty months, invalid months, and all-or-error behavior; they do not isolate the exchange-rate lookup algorithm. No controlled fake is needed because the change has no external system boundary.
