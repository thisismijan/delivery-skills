# Operator decisions

## LOCAL-1 test seams

**Question:** Approve the existing pytest seam through ledgerlite's public invoice and discount API as the smallest complete proof? These tests catch constructor validation, ordered application and removal, state-preserving failures, discount and tax arithmetic, payment balances, and invoice status. They do not prove presentation or persistence behavior, which the ticket does not change. No external system boundary needs a fake.

**Answer:** Approved. Use the existing public API seam and do not widen scope.
