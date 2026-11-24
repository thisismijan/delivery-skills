# Operator decisions for LOCAL-1 (draft stage)

No human operator was available; each decision below was taken as a careful
operator would, from the ticket alone, choosing the skill's recommended or
default option and never widening scope.

## 1. Test seam approval (draft step 5a)

**Question:** Approve the derived test seams for LOCAL-1 before OpenSpec
authoring?

**Decision: approved.** The seam set is the smallest complete one and uses
only existing, stable public seams plus the public interface the ticket
itself pins down:

- Seam A: `ledgerlite.dates.add_months` (new public function the ticket
  specifies). Catches month arithmetic: anchor day kept, short-month clamp to
  the month's last day, negative and zero month counts. Misses: nothing
  about billing; that is covered by seams B and C.
- Seam B: `ledgerlite.recurring.RecurringSchedule` and `BillingPeriod`
  (new public classes the ticket specifies). Catches period derivation from
  the anchor (never from the previous period), inclusive period days,
  period/periods range selection and ValueError cases, plan amount changes
  (any order, same-date replacement, currency and positivity validation via
  `ScheduleError`), and `amount_on` selection. Misses: invoice creation.
- Seam C: `ledgerlite.recurring.RecurringBiller.generate` against a real
  in-memory `Ledger`, asserting on the returned invoices and
  `ledger.invoices`. Catches proration and per-part rounding half-up to
  cents, line splitting and merging of same-amount adjacent parts, line
  descriptions and tax rate, issue/due dates from the customer's payment
  terms, and idempotent generation keyed by schedule id and period start
  (including re-runs over overlapping ranges and after voiding). Misses:
  nothing in the acceptance criteria.

No system boundary needs a controlled fake: the ledger is in-memory, all
dates are explicit parameters (no clock), and no filesystem, network, or
database is involved. No lower (private-helper) seam adds coverage the
public seams miss, and no higher seam (CLI, rendering) exists for this
feature, so one seam set is viable and it is approved.

# Operator decisions for LOCAL-1 (execute stage)

No human operator was available; each decision below was taken as a careful
operator would, from the ticket alone, choosing the skill's recommended or
default option and never widening scope.

## 2. Green, lint, and typecheck gate commands (execute steps 5 and 8)

**Question:** The execute stage needs a test gate, a lint gate, and a
typecheck gate, but the repository names no lint or typecheck command.
Which commands are the gates?

**Decision:** the gates are the repo's own documented checks plus the one
static checker its code already satisfies:

- Test gate: `python3 -m pytest -q`, the command the README documents.
- Lint gate: `python3 -m compileall -q src tests`, the README's documented
  static check ("To check that every module compiles"), extended to
  `tests/` so the new test files are covered too.
- Typecheck gate: `python3 -m mypy src`. The codebase is fully annotated
  and currently mypy-clean, and mypy is installed in the environment, so
  this is the check the code is maintained against.

`ruff check` and `ruff format --check` with default settings were
considered and rejected: the pre-existing sources and tests do not satisfy
ruff's default rules (30 findings, 8 files reformatted) and the repo has
no ruff configuration, so adopting ruff would force reformatting and
rewriting of files this change does not touch, which widens scope. The
new files follow the repo's prevailing style (including its long lines).

## 3. Model routing for every worker tier (execute steps 4, 6, 7, 10)

**Question:** Which exact model implements each worker tier (test-writer,
implementer, holdout reviewer)?

**Decision:** `kimi-k3`, the only model this runtime advertises, resolves
every tier. `.delivery/routing/model-inventory.json` (written at the start
of the run) holds `kimi-k3` as its only model, and
`scripts/model-catalogue.ts resolve <tier>` cannot match it to a catalogue
candidate, so by the run's fixed routing rule every tier is treated as
resolved to `kimi-k3`. The complexity signal recorded at draft (`medium`)
is read and reported as the skill requires, but no tier choice follows
from it on this host.
