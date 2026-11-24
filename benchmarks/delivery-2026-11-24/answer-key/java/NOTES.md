# library-loans: notes on the hidden tests

Java 21, Maven 3.9, JUnit 5. Each hidden command is `mvn -q -B -o clean test -Dtest=<classes>
-Dsurefire.failIfNoSpecifiedTests=false`, run from the repository root. It runs only that level's
test classes. The results are the JUnit XML files `target/surefire-reports/TEST-*.xml`, and the
`clean` means only that run's reports are there. Against the base commit, every level's hidden
tests fail to compile because the interface they call does not exist yet.

## easy: Find books by author in the catalog (5 tests)

`CatalogFindByAuthorAcceptanceTest` checks the following:

- The match ignores case and the spaces around the query.
- A partial name ("Le Guin") does not match.
- Results are sorted by title ignoring case, then by id in `String` order (`b10` before `b9` for
  two "Mort" titles).
- An unknown author gives an empty list.
- A null, empty or blank name throws `IllegalArgumentException`.

## medium: Fairer overdue fines (11 tests)

`FinePolicyAcceptanceTest` checks the following:

- A copy returned on or before its due date has no fine.
- Grace days are free and are never charged after the fact.
- Closed days are not charged.
- Closed days do not use up grace days. The test uses a Sunday plus a holiday inside the grace
  window.
- The per-loan cap applies.
- Rounding is HALF_UP and happens once, on the total. `0.125` gives `0.13`, and 3 days at `0.125`
  gives `0.38`, not `0.39`.
- The result always has scale 2, including when it is capped or the cap is zero.
- `FinePolicy` rejects negative settings.
- The policy applies through `LoanService.returnCopy`, using a child loan whose window crosses a
  Sunday.
- `fineFor(Loan, asOf)` measures an active loan to `asOf`.

## hard: Reservations that actually hold the returned copy (16 tests)

`ReservationHoldAcceptanceTest` checks the following:

- Reserving is refused while a copy is on the shelf, and allowed when every copy is on loan or in
  repair, or the only copy is held for someone else.
- Reserving is refused for a member who currently has the book on loan.
- A return creates a hold for the head of the queue: status `ON_HOLD`, expiry on the return date
  plus 3, and the queue shrinks.
- A return with an empty queue puts the copy back on the shelf.
- Other members cannot borrow a held copy, including the next member in the queue.
- The holder can borrow on the last day of the hold.
- An expired hold passes to the next member with expiry on the previous expiry plus 3.
- When several holds expire before anyone looks, the hold still counts from each previous expiry,
  not from today.
- Expiry with an empty queue frees the copy. The test checks this lazily, through `checkout` and
  `reserve`.
- Each returned copy of a two-copy book goes to the next member in line.
- `Catalog.availableCopies` excludes a held copy.
- `holdsFor` is sorted by expiry and then by copy id.
- `holdOn` and `holdsFor` throw `NotFoundException` for an unknown copy or member.

## very-hard: Loan limits, renewals and history export under concurrency (22 tests)

`LoanLimitsAndRenewalsAcceptanceTest` (13 tests) checks the following:

- The limit for each membership type.
- A member cannot go over their limit until they return a loan.
- The limit is checked before copy availability, and suspension before the limit.
- `checkoutAny` picks the smallest copy id in `String` order (`c-10`, then `c-2`, then `c-3`,
  although `c-3` was registered first), and throws `NotFoundException` for an unknown book or
  member.
- A renewal extends from the current due date, not from today, and moves past a closed holiday.
- A loan can be renewed at most twice. A refused renewal changes nothing.
- A reservation blocks renewal whoever placed it, including the borrower. Cancelling the
  reservation unblocks it.
- Renewing on the due date is allowed. The day after is `OVERDUE`.
- A returned loan is `NOT_ACTIVE`, and an unknown loan id throws `NotFoundException`.
- When several rules apply, the reason follows the stated order.

`ConcurrentLendingAcceptanceTest` (5 tests) uses real threads, released together by an
`ExecutorService` and a `CountDownLatch`. Each scenario runs 25 rounds, and the assertions are on
counts and sets only:

- 16 threads take the last copy. Exactly one succeeds.
- 20 threads call `checkoutAny` on 5 copies. Each copy is lent exactly once.
- One child member checks out from 12 threads. Exactly 3 succeed and 9 get
  `LoanLimitExceededException`.
- 12 threads renew one loan. Exactly 2 succeed, the rest are refused with `LIMIT_REACHED`, and the
  due date reflects two renewals.
- 30 threads call `checkoutAny` on 10 copies. The ids are exactly `L-1` to `L-10`, and the next
  checkout is `L-11`.

An implementation without locking failed all 5 tests on every run.

`LoanHistoryExportAcceptanceTest` (4 tests) checks the following:

- The exact header and rows, with an empty `returned_on` for an active loan, and the renewed due
  date and count.
- Row order is by date, then member, then numeric loan number. A loan made later with an earlier
  borrow date comes first, and `L-9` comes before `L-10`.
- CSV quoting of a comma and of embedded double quotes.
- The date range is inclusive, an empty range gives the header only, and `from` after `to` throws
  `IllegalArgumentException`.

## Reference patches

Each `reference/<level>.patch` changes the source and adds a small unit test file of its own,
with a name different from every hidden file.
