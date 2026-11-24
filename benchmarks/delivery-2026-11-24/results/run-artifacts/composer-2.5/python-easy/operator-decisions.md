# Operator decisions (benchmark)

## Test seam approval (step 5a)

**Question:** Approve using pytest unit tests on `Invoice.is_overdue` in `tests/test_invoice.py` as the sole verification seam?

**Answer:** Yes. This is the highest stable public seam for the new method; it catches all acceptance criteria (due-date boundary, paid/zero/void never overdue, part-paid overdue, non-mutation) and misses only integration concerns outside invoice scope, which the ticket excludes.