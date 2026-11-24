# Operator decisions

## Test seam approval

Question: Approve testing calendar arithmetic through the public `add_months` function, and recurring behaviour through the public `RecurringSchedule` and `RecurringBiller.generate` APIs using the real in-memory `Ledger`?

Answer: Approved. This is the smallest complete proof: `add_months` directly proves calendar-month clamping, while the recurring public APIs prove schedule validation, anchor-derived periods, proration, invoice creation, and ledger-scoped idempotency. The date seam does not prove schedule or invoice behaviour. The recurring seam does not independently localise calendar arithmetic failures and does not prove cross-process persistence or concurrency, which the in-memory ledger does not provide. No controlled fake is needed because `Ledger` is the existing in-memory system boundary.
