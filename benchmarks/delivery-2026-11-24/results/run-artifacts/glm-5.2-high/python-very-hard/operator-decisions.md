# Operator decisions for LOCAL-1 draft

No human operator is available in this benchmark. Decisions below are made
as a careful operator would, from the ticket alone, taking the skill's
recommended/default option and never widening scope.

## Step 5a — Test seam approval

Question: Approve the selected test seams for the recurring-invoice change?

Answer: Yes — approve the smallest complete set of public seams.

Selected seams (all public, highest stable):

1. `add_months(day, months)` in `ledgerlite/dates.py` — pure function.
   Catches: month arithmetic, short-month clamping (31 Jan -> 28 Feb -> 31 Mar),
   zero/negative `months`. Misses: nothing for its contract.
2. `BillingPeriod` (`start`, `end`, `days`) in `ledgerlite/recurring.py` —
   frozen dataclass. Catches: period boundaries and inclusive day count.
   Misses: nothing for its contract.
3. `RecurringSchedule` (`period`, `periods`, `amount_on`, `change_amount`,
   constructor validation) in `ledgerlite/recurring.py`. Catches: periods
   worked out from the anchor each time, `ends_on` handling, amount changes
   and currency checks, negative/out-of-range index errors, `end < start`
   errors. Misses: nothing for its public contract.
4. `RecurringBiller.generate(schedule, start, end)` plus the existing
   `Ledger.invoices` / `Invoice.lines` / `LineItem` fields. Catches: invoice
   creation, one line per part in date order, unit-price shares rounded
   half-up on their own, line descriptions, due-date via customer terms,
   and idempotence across same/overlapping ranges and across separate
   `RecurringBiller` instances on the same ledger. Misses: private
   part-splitting internals (not a seam; behaviour is observed through
   invoice lines).

System boundary needing a controlled fake: none. The `Ledger` is an
in-memory object with no I/O, so the real `Ledger` is used directly; no
fake or stub is introduced.

This is the fewest seams that cover all three acceptance criteria; no
private internals are exposed as seams.
