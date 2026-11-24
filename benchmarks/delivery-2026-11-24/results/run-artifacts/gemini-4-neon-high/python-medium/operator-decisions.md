# Operator Decisions — LOCAL-1 (draft)

## Step 5a: Test seam approval

**Question:** Approve the test seam selection for `LOCAL-1` (Discount codes on invoices) before authoring OpenSpec artifacts.

- **Recommended seam set (Option A):** Public API of `ledgerlite.errors` (`DiscountError`) and `ledgerlite.invoice` (`PercentageDiscount`, `FixedDiscount`, `Invoice.apply_discount`, `Invoice.remove_discount`, `Invoice.discounts`, `Invoice.discount_total`, `Invoice.subtotal`, `Invoice.tax_total`, `Invoice.total`, `Invoice.balance_due`, `Invoice.status`), exercised via `pytest` with the existing `ledger` and `issued` fixtures in `tests/conftest.py` for payment-recording and status integration. No controlled fakes are required because `ledgerlite` is pure in-memory Python with no external I/O boundaries.
  - **Catches:** Dataclass construction validation (positional/keyword args, empty/whitespace codes, percent range `(0, 100]`, positive `Money` amount, `DiscountError` subclassing `LedgerError`), discount ordering, case-insensitive duplicate code checks across both kinds, single percentage discount limit, currency mismatch, paid/void state guards, atomicity on error, removal and missing-code error, exact half-up rounding for percentage discount and scaled tax, fixed discount summation, subtotal capping, zero-subtotal handling, non-negative total, and `balance_due`/`status`/overpayment behaviour after discounts.
  - **Misses:** Plain-text invoice rendering (`render_invoice`) and report formatting (`reports.py`), which are unchanged by this ticket and rely on `Invoice.total()`, `Invoice.balance_due()`, and `Invoice.status`.
- **Rejected Option B:** Indirect testing exclusively through `Ledger` and `reports`/`render` — misses direct checks on `DiscountError` construction, `invoice.discounts` ordering, and exact `subtotal()`/`discount_total()`/`tax_total()` breakdown while coupling tests to unrelated modules.
- **Rejected Option C:** Unit testing private `Invoice` internals/helpers — couples tests to implementation details instead of the stable public contract.

**Answer:** Approved Option A (recommended default seam set). Scope stays strictly limited to the ticket (`ledgerlite/errors.py`, `ledgerlite/invoice.py`, and package re-exports in `ledgerlite/__init__.py`).
