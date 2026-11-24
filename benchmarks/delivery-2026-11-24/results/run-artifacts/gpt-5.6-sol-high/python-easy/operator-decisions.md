# Operator decisions

No operator decisions were required.
# Operator decisions

## LOCAL-1 test seams

Question: Approve direct tests of the public `Invoice.is_overdue(on)` method in `tests/test_invoice.py` as the single test seam?

Answer: Approved. This existing public seam proves due-date boundaries, unpaid and part-paid balances, fully paid and zero-total invoices, void invoices, and that the query leaves invoice state unchanged. It does not cover ledger-wide overdue-invoice discovery or reminders, which are explicitly out of scope. No system boundary or fake is needed.
