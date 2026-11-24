# Operator decisions

- Question: Approve the proposed test seam before drafting the specification?
  Answer: Approved the existing public `Invoice.is_overdue(on)` seam, exercised in `tests/test_invoice.py` with the existing invoice fixtures. It is the smallest complete proof: it catches the due-date boundary, paid and zero-balance cases, partial payment, void invoices, and non-mutation. It does not prove reminder workflows or clock integration, which are explicitly out of scope.
