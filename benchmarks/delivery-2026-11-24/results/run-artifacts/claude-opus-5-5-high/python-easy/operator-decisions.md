# Operator decisions for LOCAL-1 (draft stage)

No human operator was available. Each question the draft skill puts to the
operator was decided from the ticket alone, taking the skill's recommended or
default option and never widening scope.

## 1. Step 0: is this a run?

- Question: Is loading the draft skill an authorised run?
- Answer: Yes. The stage was invoked by name (`/draft LOCAL-1`), so it is a
  named invocation and step 0 asks no extra question.

## 2. Step 5a: approve the test seams

- Question: Do you approve these test seams before any OpenSpec artifact is
  authored?
  - One seam: the public method `Invoice.is_overdue(on)`, exercised in the
    existing `tests/test_invoice.py` with invoices built through the existing
    `ledger` and `issued` fixtures in `tests/conftest.py`, payments recorded
    through `Ledger.record_payment`, voiding through `Invoice.void`, and a
    zero-total invoice made by `Ledger.create_invoice` with no lines.
  - It catches the due-date boundary, the balance check, the void rule, the
    part-paid case, and any change the call makes to the invoice.
  - It misses anything outside the method: ledger-wide queries, reminders,
    and reading the machine clock, all out of scope. No controlled fake is
    needed because the date is passed in and there is no system boundary.
- Answer: Approved as proposed. It is the existing, highest stable public
  seam the ticket names, and one seam covers every acceptance criterion and
  numbered rule. Only one seam set is viable, so no alternative seam set was
  put forward for a choice.

# Operator decisions for LOCAL-1 (execute stage)

## 3. Step 3: ticket status sync was skipped

- Question: The board sync skipped moving LOCAL-1 to in-progress because the
  repository has no confirmed board map. Should the ticket be moved some other
  way?
- Answer: No. The skill says to name the skip and continue, and never to move
  the ticket any other way.

## 4. Steps 4 and 6: model tiers that do not resolve

- Question: The model catalogue has no live model for the `standard` tier,
  because the benchmark's only advertised model is `claude-opus-5-5-high`.
  Which model writes the tests and the implementation?
- Answer: `claude-opus-5-5-high`. The benchmark fixes routing so every tier
  resolves to that one model, which is the only model in
  `.delivery/routing/model-inventory.json`. The selection itself still came
  from the scripts: `select-model.ts implement medium` printed `sonnet`, which
  maps to `standard`, so no frontier justification was needed.

## 5. Step 8: which lint and type-check commands the gates run

- Question: The repository configures no linter, formatter, or type checker,
  and none is installed. What do the lint and type-check gates run, and is
  there a formatter to run before each commit?
- Answer: Use the repository's own documented check rather than adding a tool,
  which would widen scope. The lint gate runs
  `python3 -m compileall -q src tests`, so every source and test file must
  compile. The type-check gate runs the README's check,
  `python3 -m compileall -q src`. There is no formatter to run before a
  commit. The review packet and change description must say plainly that no
  real lint or type analysis was done.
