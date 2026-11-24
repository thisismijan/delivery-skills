# Operator decisions for the LOCAL-1 draft run

No human operator is available in this benchmark. Each decision below was made
as a careful operator would from the ticket alone: the skill's recommended or
default option, never widening scope.

## 1. Test seam approval (draft step 5a)

**Question:** Approve the derived test seams for LOCAL-1 before any OpenSpec
artifact is authored?

**Decision:** Approved as derived.

**Seams:** one seam — direct pytest unit tests against the public
`Invoice.is_overdue(on: datetime.date) -> bool` method in
`tests/test_invoice.py`, building invoices through the existing `ledger` /
`issued` fixtures and `support.usd` helpers.

- **What it catches:** every numbered rule and acceptance criterion on the
  ticket: the due-date boundary (False on the due date, True the day after),
  paid-in-full, zero-total, void (always False), part-paid past due (True),
  and purity (the call does not change the invoice).
- **What it misses:** nothing material. The method is a pure query over
  invoice state; there is no I/O, no ledger interaction, and no integration
  surface a higher seam would exercise.
- **System boundaries needing a controlled fake:** none. The date is passed
  in as an argument, which removes the machine-clock boundary by design.

**Why this is the smallest complete proof:** the public method is the highest
stable public seam that proves the behaviour, it is an existing seam family
(the pytest suite already tests `Invoice` public methods directly), and one
seam covers every scenario. Driving the same assertions through heavier
ledger-level setup would test the same seam with more coupling and no extra
coverage, so no second seam set is viable.

# Operator decisions for the LOCAL-1 execute run

## 2. Lint and typecheck gates (execute step 8)

**Question:** The execute stage runs "lint" and "typecheck" gates, but this
repository configures neither a linter nor a typechecker, and none is
installed. What runs in those gate slots?

**Decision:** Run the repository's own documented static check,
`python3 -m compileall -q src tests` (the README names it as the way to
check that every module compiles), once for the lint artifact and once for
the typecheck artifact, and say plainly in the review-facing summary that
no lint or typecheck tooling exists in this repository, so those two gates
prove byte-compilation only. Installing or configuring new tooling would
widen the change's scope, so none was added.

## 3. Formatter before commits (execute step 8)

**Question:** Step 8 asks for "the formatter the lint gate checks in fix
mode" to run on each commit's files. Which formatter runs here?

**Decision:** None. No formatter is configured or installed in this
repository, so there was nothing to run before the test or source commits;
the new code was written in the file's existing style instead.

## 4. Model routing (benchmark-fixed)

**Question:** Which exact models dispatch the test-writer, implementer, and
holdout reviewer?

**Decision:** Not an operator choice in this run: the benchmark fixes model
routing, so `.delivery/routing/model-inventory.json` holds `kimi-k3-high`
as the only model and every tier (`standard` for the test-writer and the
`sonnet`-selected implementer, `frontier` for the holdout reviewer)
resolves to it, even though the factory catalogue script cannot resolve
those tier names against a one-model inventory.
