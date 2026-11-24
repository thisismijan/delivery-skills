# Operator decisions — java-very-hard run

No human operator is available in this benchmark. Each decision below was made
as a careful operator would from the ticket alone, taking the skill's
recommended or default option without widening scope.

## 1. Draft stage, step 5a — test seam approval for LOCAL-1

**Question:** Approve the proposed test seams before any OpenSpec artifact is
authored? (A single-step `/draft` requires explicit operator approval of the
seams; a feasibility `proceed` verdict is not approval.)

**Proposed seams:**

- One seam: the public `com.example.library.LoanService` API (`checkout`,
  `checkoutAny`, `renew`, `exportHistory`, and the existing `returnCopy`,
  `activeLoanFor`, `reserve`, `reservationsFor`), driven from JUnit 5 tests
  under `src/test/java/com/example/library/` with the real in-memory
  collaborators (`Catalog`, `MemberRegistry`, `DueDatePolicy` on
  `LibraryCalendar.alwaysOpen()` or a fixed-closed-days calendar,
  `FineCalculator`) and the existing `MutableClock` test clock.
  - Catches: every numbered rule in the ticket — loan limits and the checkout
    rule ordering, `checkoutAny` copy selection, all four renewal refusal
    reasons in order, renewal from the current due date, every concurrency
    guarantee (one loan per copy, per-member limits, at most two renewals,
    gapless loan ids), and the CSV export's header, quoting, and stable row
    order — at the same level a kiosk caller experiences them.
  - Misses: nothing observable through the public API. It does not inspect the
    private locking structure; the contract under test is behavioural
    ("as if the calls ran one at a time"), so no test needs to.
  - Boundary fake: time is the only system boundary. The constructor-injected
    `java.time.Clock` (test `MutableClock`) is the controlled fake. No new
    fakes, no mock framework (none is on the classpath).
- The `MembershipType.maxActiveLoans()` mapping and `Loan.renewals()` are
  verified through that same seam (limit enforcement, renewal counts); the
  closed three-value enum mapping is also directly asserted in the existing
  enum test style. No second seam is needed.

This is the existing, highest stable public seam and the fewest seams for
complete scenario coverage. Alternatives considered: testing
`LoanRepository`/`Catalog` internals directly (lower, implementation-coupled
seam; rejected — it cannot express the member-facing rules and would freeze
the locking design), and a mock-based seam (rejected — no mock framework is a
dependency and every collaborator is already an in-memory fake-friendly type).

**Answer:** Approved as proposed. Scope is unchanged from the ticket.

## 2. Execute stage, step 8 — lint gate definition for a repo with no linter

**Question:** The skill's step 8 runs "the full green gate, lint, and typecheck"
for the source commit. This Java/Maven repository configures no linter or
formatter (no Checkstyle, PMD, Spotless, Prettier, or biome). What should the
lint gate be?

**Answer:** Green is `mvn test` through `test-gate.ts`; typecheck is
`mvn -q test-compile` through `quiet-run.ts`; lint is
`javac -Xlint:all,-serial -Werror` over the main sources. The `serial`
category is excluded because the repository's pre-existing exception style
defines no `serialVersionUID` anywhere, and a first run with plain
`-Xlint:all` failed only on those pre-existing, untouched classes
(evidence: `lint-6802345.log` vs the passing `lint-6802345-pass.log`, both
kept in the change's review directory with a `gates.md` note). No production
code was changed to satisfy the gate, and no formatter fix-mode run was
possible, since the repo has no formatter. Scope is unchanged from the
ticket.
