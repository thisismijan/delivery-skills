# Operator decisions

- Question: Approve the proposed test seam before drafting the specification? The existing pytest invoice behaviour tests exercise the public `Invoice` API through `tests/test_invoice.py`; they catch discount validation, mutation safety, amount calculations, paid-status behaviour, and tax scaling. They do not prove invoice rendering or persistence, neither of which is required by this ticket. No controlled fake is needed.
  Answer: Approved. Use the existing public `Invoice` pytest seam because it is the smallest complete proof of all acceptance criteria and avoids adding a lower-level or unrelated seam.
