# Operator decisions — draft stage, LOCAL-1

No human operator is available in this benchmark. Each approval the draft
skill asks for is decided here as a careful operator would, from the ticket
alone, taking the skill's recommended or default option without widening
scope.

## Decision 1: test seam approval (draft step 5a)

**Question.** The draft skill requires explicit operator approval of the test
seams before any OpenSpec artifact is authored (single-step `/draft`, no
`continuous-delivery` ledger). Approve the derived seams?

**Options considered.**

- Option A (recommended): two seams, both existing public-API unit-test
  seams in the pytest suite. Seam 1 is `ledgerlite.fx.RateTable`
  (`add_rate`, `rate_for`, `convert`) tested directly; it catches ticket
  rules 1-5 (construction and currency validation, rate validation and
  replacement, latest-on-or-before lookup, `MissingRateError` naming the
  currency and date, per-call half-up rounding) and misses the monthly
  aggregation. Seam 2 is `ledgerlite.reports.monthly_revenue` tested through
  a real `Ledger` built with its public API, exactly as
  `tests/test_reports.py` does today; it catches rules 6-13 (calendar-month
  window, per-payment conversion and rounding before summing, one row per
  customer, total-descending then customer_id ordering, report total and
  currency, empty month, `MissingRateError` instead of a partial report,
  month validation) and misses RateTable internals. `MissingRateError`
  needs no third seam: its attributes are asserted where it is raised. No
  system boundary needs a controlled fake; the ledger and rate table are
  in-memory and rates are entered explicitly.
- Option B: one seam, only `monthly_revenue` end-to-end. Misses
  RateTable-only public behaviors not distinctly reachable through the
  report (rate replacement, base-currency `rate_for` with no rates,
  `add_rate` and constructor validation) and couples those rules to report
  scaffolding.
- Option C: three seams, adding a separate `MissingRateError` test module.
  Materially equivalent to A for the error; the extra seam adds a file
  without new coverage.

**Answer.** Approved Option A, the skill's preference order (existing seam
over new, highest stable public seam, fewest seams for complete coverage).
The RateTable and report seams together cover every numbered rule and all
three acceptance criteria; no scenario is left without a seam.

# Operator decisions — execute stage, LOCAL-1

## Decision 2: model routing (benchmark adaptation 4)

**Question.** The execute skill resolves `standard` and `frontier` tiers through
`scripts/model-catalogue.ts` against `.delivery/routing/model-inventory.json`.
The catalogue rejects the only advertised model (`kimi-k3`), so resolution
exits non-zero for both tiers.

**Answer.** Per benchmark adaptation 4, the benchmark fixes model routing:
`.delivery/routing/model-inventory.json` holds `kimi-k3` as the only model,
and every tier a step resolves (`standard` for the test-writer, `standard`
for the implementer after `select-model.ts implement medium` printed
`sonnet`, `frontier` for the holdout reviewer) is treated as resolved to
`kimi-k3`. No scope change results; every role is played by the same model.

## Decision 3: lint and typecheck gate commands (execute step 8)

**Question.** The skill requires green, lint, and typecheck gates but does not
name commands; this repository declares no linter or typechecker in
`pyproject.toml`.

**Options considered.**

- Option A: green = `python3 -m pytest -q` (README's documented check);
  lint = `python3 -m compileall -q src tests` (the README's own static
  check, "to check that every module compiles"); typecheck =
  `python3 -m mypy src` (passes clean on the untouched baseline).
- Option B: lint = `ruff check`. Rejected: default ruff flags 26
  pre-existing findings on the untouched baseline, so the gate would fail
  on code outside this change, and fixing those would widen scope.
- Option C: skip lint and typecheck. Rejected: the skill requires all three
  gates and the review packet carries their artifacts as evidence.

**Answer.** Option A. All three commands pass on the untouched baseline, so
any failure after the change is attributable to the change. mypy checks
`src` only, matching the package's typed surface; tests are exercised by
the green gate.
