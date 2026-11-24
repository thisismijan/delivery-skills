# Operator decisions for LOCAL-1 (draft stage)

No human operator is available in this benchmark. Decisions are made as a
careful operator would from the ticket alone, taking the skill's recommended
or default option and never widening scope.

## Decision 1 — Test seam approval (draft step 5a)

Question: The skill requires explicit operator approval of the test seams
before authoring any OpenSpec artifact. Which seam set should be used to
prove the behaviour in LOCAL-1?

Answer: Use the existing stable public seam — the `LoanService` API exercised
through JUnit 5 in `src/test/java/com/example/library/LoanServiceTest.java`,
with the already-injected `MutableClock` controlling "today", and the real
`Catalog` / `MemberRegistry` / `DueDatePolicy(LibraryCalendar.alwaysOpen())`
collaborators set up before each test. Concurrency scenarios use the same seam
with `java.util.concurrent` latches/`ExecutorService` to drive many threads
against one `LoanService` instance.

Rationale: This is the highest stable public seam already covering
`checkout`, returns, reservations and overdue logic. It observes every
behaviour LOCAL-1 adds (limits, `checkoutAny`, `renew`, `exportHistory`,
concurrency invariants, id ordering) through the real public surface, with
no new abstraction or fake. Rule 10 of the ticket guarantees books, copies
and members are set up before concurrent use, so the real collaborators are
a controlled boundary, not a fake. No lower or alternative seam is needed.

What each seam catches and misses:
- Catches: the full observable behaviour of `LoanService` — return values,
  thrown exception types and ordering, persisted loan state, copy status
  transitions, CSV output text, and the externally observable concurrency
  invariants (no double-lent copy, no over-limit member, contiguous ids,
  at most two renewals).
- Misses: internal synchronisation structure (which lock, which field) —
  intentionally, since the contract is outcome equivalence under
  concurrency, not a specific lock. No system boundary needs a controlled
  fake beyond the injected clock.

Coverage limits: the seam proves behaviour, not implementation. A test that
passes does not prove the chosen lock is optimal, only that the observable
outcome matches the serial specification.
