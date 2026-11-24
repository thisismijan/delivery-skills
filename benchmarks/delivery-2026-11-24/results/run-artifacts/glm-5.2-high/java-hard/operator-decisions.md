# Operator decisions for LOCAL-1 draft

No human operator is available in this benchmark. Each decision below is
made as a careful operator would, from the ticket alone, taking the skill's
recommended/default option and never widening scope.

## Step 5a — Test seam approval

Question (skill step 5a): approve the derived test seams for the change, or
revise them. A single-step `/draft` requires explicit operator approval of
the seams before any OpenSpec artifact is authored.

Decision: approve the seams as derived.

Selected seam set (the smallest complete proof):

- Seam: the existing public `LoanService` API, driven from JUnit, against the
  real in-memory `Catalog`, `MemberRegistry`, `DueDatePolicy`,
  `FineCalculator`, and a `MutableClock`. This is the same seam
  `LoanServiceTest` and `ReservationTest` already use, extended to cover the
  new hold/expiry behaviour and the new `holdOn` / `holdsFor` methods.
- Why it is the smallest complete proof: every acceptance criterion is
  observable through `LoanService`'s public methods and
  `Catalog.getCopy(copyId).status()`. No second seam is needed.
- What it catches: reserving against an `AVAILABLE` copy throws
  `ReservationNotAllowedException`; reserving while holding an active loan of
  the book throws; returning into a non-empty queue creates an `ON_HOLD` hold
  for the first member with `expiresOn` = return date + 3 days and removes
  them from the queue; returning into an empty queue stays `AVAILABLE`;
  only the held member can check the held copy out, others get
  `CopyUnavailableException`; checkout ends the hold and the copy goes
  `ON_LOAN`; calling any public method after `expiresOn` passes the hold to
  the next member (new `expiresOn` = previous + 3 days) or, with nobody left,
  makes the copy `AVAILABLE`; chained expiry passes on repeatedly;
  `holdOn(copyId)` returns the active hold or empty and throws
  `NotFoundException` for an unknown copy; `holdsFor(memberId)` returns active
  holds sorted by `expiresOn` then copy id and throws `NotFoundException` for
  an unknown member.
- What it misses: internal storage representation of holds (not behaviour).
- System boundary needing a controlled fake: the service clock, already
  controlled by the existing `MutableClock`. No database, no network, no other
  fake is required.

Only one viable seam set, so `reference/seam-options.md` was not consulted.
The acceptance criteria are deterministic date and copy-status rules, not
rules written from sample data, so `reference/held-out-samples.md` does not
apply.
