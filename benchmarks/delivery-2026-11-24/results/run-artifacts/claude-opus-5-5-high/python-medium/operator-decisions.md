# Operator decisions for LOCAL-1 (draft stage)

No human operator was available. Each decision below was taken as a careful
operator would from the ticket alone, using the skill's recommended or default
option and never widening scope.

## 1. Model tier resolution

- **Question:** The model catalogue lists `claude-opus-5-5-high` only under
  the frontier tier, so `model-catalogue.ts resolve standard` reports no
  standard model in the recorded inventory. Which model runs the standard tier
  roles (ticket assessor, explain-back reader)?
- **Answer:** The benchmark fixes routing to a single model, so every tier,
  standard and frontier, resolves to `claude-opus-5-5-high`. The inventory at
  `.delivery/routing/model-inventory.json` lists only that model.

## 2. Test seam approval (step 5a)

- **Question:** Approve the proposed test seams before any OpenSpec artifact is
  authored? Proposed: one seam, the public `ledgerlite` invoice API
  (`PercentageDiscount`, `FixedDiscount`, `Invoice.apply_discount`,
  `Invoice.remove_discount`, `Invoice.discounts`, `discount_total`,
  `subtotal`, `tax_total`, `total`, `balance_due`, `status`), driven from a new
  pytest file through the existing `ledger` and `issued` fixtures, with
  payments recorded through `Ledger.record_payment` and voiding through
  `Invoice.void`. No controlled fake is needed because the library is pure and
  in memory.
- **Answer:** Approved as proposed. It is an existing seam (the one
  `tests/test_invoice.py` already uses), the highest stable public seam that
  proves every rule, and a single seam covers every scenario. The rejected
  alternatives (plain-text rendering, a new ledger-level discount API, private
  helpers) are recorded in `design.md`.

## 3. Discounts on the rendered invoice

- **Question:** `render_invoice` prints Subtotal, Tax and Total. Once a
  discount applies, the printed Total no longer equals Subtotal plus Tax.
  Should this change add a discount row to the rendered invoice?
- **Answer:** No. The ticket asks only for the invoice model and its totals and
  does not mention rendering. Adding it would widen scope. The design records
  it as a known limitation for a follow-up ticket.

# Operator decisions for LOCAL-1 (execute stage)

## 4. Model tier resolution for the execute roles

- **Question:** `model-catalogue.ts resolve standard` finds no standard model in
  the recorded inventory. Which model plays the test writer (standard tier)?
- **Answer:** The benchmark fixes routing to one model, so every tier resolves
  to `claude-opus-5-5-high`. The inventory at
  `.delivery/routing/model-inventory.json` was rewritten with that model only.

## 5. Lint and typecheck commands for the green gates

- **Question:** The repository configures no linter, formatter or type checker.
  Its code is not formatted by ruff's formatter and fails ruff's broader rule
  sets, but passes ruff's classic default rules and `mypy src`. Which commands
  should the lint and typecheck gates use?
- **Answer:** Lint is `ruff check --isolated --select E4,E7,E9,F src tests`
  (pyflakes plus pycodestyle errors, clean on the baseline) with no formatter
  step, because the lint gate checks no formatting. Typecheck is `mypy src`,
  also clean on the baseline. Adopting a stricter rule set or reformatting the
  codebase would widen scope. These gates were not reached in this run.

## 6. Red gate refused a collection error

- **Question:** The red gate exited non-zero because pytest could not import
  the new test module (exit code 2, a collection error) rather than reporting
  failing tests (exit code 1). Should the run rewrite the committed tests or
  change the red command so the gate accepts it, or stop?
- **Answer:** Stop and escalate. The skill says only the red gate's exit code
  decides, that a non-zero exit stops and escalates with no MR, and that a
  gate's result is never overridden by the agent's own reading. Step 5 offers
  no retry loop. Rewriting already committed tests after the gate ran, or
  adding a pytest flag that turns collection errors into exit 1 while running
  zero tests, would be working around the gate. The escalation is recorded as a
  note on the work item.
