# Operator decisions (benchmark)

## Step 5a — Test seam approval

**Question:** Which test seams should prove discount behaviour on invoices?

**Answer:** Use the existing invoice unit-test seam in `tests/test_invoice.py`, extended with focused cases for discount types, totals, tax scaling, and error paths. No separate integration or ledger-level seam; ledger create/record flows are unchanged and invoice discount rules are fully exercised through `Invoice` and the shared `support` fixtures. Rationale: this matches how line edits, payments, and void state are already tested and is the highest stable public seam for invoice arithmetic and lifecycle.