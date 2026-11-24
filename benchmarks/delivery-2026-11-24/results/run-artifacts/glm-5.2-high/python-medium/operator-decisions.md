# Operator decisions for LOCAL-1 (draft)

No human operator is available in this benchmark. Each decision below is the
careful-operator default the skill recommends, taken from the ticket alone and
never widening scope.

## Step 5a — Test seam approval

Question: Which test seams prove the discount behaviour, and are they approved?

Answer: Approved. Use the existing public pytest seam over the `Invoice`,
`Money`, and error classes. Add one new test module `tests/test_discount.py`
that follows the repository's one-test-file-per-concern pattern
(`test_invoice.py`, `test_money.py`, ...) and reuses the existing
`tests/support.py` helpers (`usd`, `eur`) and `tests/conftest.py` fixtures.

What each seam catches:
- `tests/test_discount.py` exercises `PercentageDiscount`/`FixedDiscount`
  construction validation, `apply_discount`/`remove_discount`, `discount_total`,
  the scaled `tax_total`, `total`/`balance_due`/status, and every error case
  (duplicate code, second percentage, currency mismatch, paid/void state, and
  the "invoice left exactly as it was" atomicity rule).
- The existing `tests/test_money.py` already proves half-up cent rounding, on
  which the percentage part and scaled tax rely, so no new seam is needed there.

What it misses:
- No system boundary needs a controlled fake; the discount logic is pure
  in-memory arithmetic over `Money`, so the unit seam is complete.

This is the smallest complete proof: one new test module on the existing
public seam, no new boundary fakes.
