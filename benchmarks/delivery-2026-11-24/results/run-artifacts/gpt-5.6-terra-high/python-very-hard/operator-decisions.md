## Test seam approval — LOCAL-1

Question: Approve the smallest complete proof set: direct public tests for `add_months`, `BillingPeriod`, and `RecurringSchedule`; plus end-to-end public tests through `RecurringBiller.generate` and the in-memory `Ledger.create_invoice` path?

Answer: Approved. This proves calendar anchoring, validation, period and amount selection at their public interfaces, then proves invoice lines, proration, due dates, persisted idempotency, and unchanged prior invoices through the production ledger boundary. Direct schedule tests do not prove invoice integration; end-to-end generation tests do not isolate calendar and schedule edge cases. No controlled fake is needed because `Ledger` is an in-memory stable production boundary.
