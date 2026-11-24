# Operator decisions

## Step 5a: Test seam approval for LOCAL-1

**Question:** Do you approve the following test seam for `LOCAL-1` ("An invoice can tell whether it is overdue on a given date")?

- **Selected seam:** Direct `pytest` tests against the public `Invoice.is_overdue(on: datetime.date) -> bool` method in `tests/test_invoice.py` (using existing `ledger` / `issued` fixtures from `tests/conftest.py` and direct `Invoice` / `LineItem` instances for zero-total and edge cases). No controlled fakes are needed because `on` is passed explicitly and there are no external I/O or clock boundaries.
- **What it catches:** Date boundary checks (`on < due_date`, `on == due_date`, `on > due_date`), all invoice states (open/unpaid, partially paid, paid in full, zero-total via empty lines or zero-priced lines, void), non-mutation of invoice state across calls, `bool` return values, and independence from the machine's clock.
- **What it misses:** Future higher-level ledger queries, reports, or reminder workflows (explicitly out of scope for `LOCAL-1`) and static type-checker checks not configured in `pyproject.toml`.
- **Alternatives not chosen:**
  - Testing via a new `Ledger` method or report seam: rejected because the ticket specifies that nothing else in the public interface changes.
  - Testing an internal private helper: rejected because the public `Invoice.is_overdue(on)` method directly covers every scenario with no extra seam.

**Decision:** Approved. Use the single existing public seam `Invoice.is_overdue(on)` in `tests/test_invoice.py` without widening the public interface or adding speculative seams.
