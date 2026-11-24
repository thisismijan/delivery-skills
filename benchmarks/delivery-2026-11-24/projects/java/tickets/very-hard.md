# Loan limits, renewals and a history export that hold up under concurrent use

## Context

We are adding self-service kiosks next to the desk terminals. Every kiosk and terminal shares one
`LoanService` instance, so its methods will be called from many threads at once. In the pilot two
things went wrong. Two kiosks lent the same last copy of a book to two different members. A
member who tapped quickly at two kiosks ended up with more books than their membership allows,
although we did not enforce a limit at all until now.

At the same time, members want to renew loans themselves at a kiosk, and the auditors want a
loan-history export they can compare between runs, which means its row order must never change.

## User stories

- As a library member using a self-service kiosk, I want to borrow and renew loans correctly while other kiosks are in use, so that no copy is lent twice and my membership's loan limit is always respected.

## What to build

Rules:

**Loan limits**

1. Each membership type has a maximum number of active loans:
   `ADULT` 5, `CHILD` 3, `STAFF` 10, available as `MembershipType.maxActiveLoans()`.
2. `checkout` throws `LoanLimitExceededException` when the member already has that many active
   loans. Returned loans do not count.
3. `checkout` checks its rules in this order, and the first rule that fails decides the
   exception:
   1. unknown member, then unknown copy: `NotFoundException`
   2. suspended member: `MemberSuspendedException`
   3. member at their limit: `LoanLimitExceededException`
   4. copy not available: `CopyUnavailableException`

   So a member at their limit who asks for a copy that is already out gets
   `LoanLimitExceededException`.

**Borrowing any copy of a book**

4. `checkoutAny(memberId, bookId)` lends one available copy of the book: the `AVAILABLE` copy
   with the smallest copy id in plain `String` ordering (so `"c-10"` comes before `"c-2"`). It
   checks the same rules in the same order as `checkout`, with an unknown book in place of an
   unknown copy. It throws `CopyUnavailableException` when the book has no available copy.

**Renewals**

5. `renew(loanId)` throws `NotFoundException` for an unknown loan id.
6. A renewal is refused with `RenewalRefusedException`, whose `reason()` says why. The rules are
   checked in this order and the first that applies is the reason:
   1. `NOT_ACTIVE`: the loan has been returned.
   2. `OVERDUE`: today is after the loan's due date. Renewing on the due date itself is allowed.
   3. `LIMIT_REACHED`: the loan has already been renewed twice. A loan can be renewed at most two
      times.
   4. `BOOK_RESERVED`: the loan's book has at least one reservation in its queue
      (`reservationsFor(bookId)` is not empty), whoever placed it, including the borrower.
7. A successful renewal extends the loan from its **current due date**, not from today. The new
   due date is what `DueDatePolicy.dueDate(memberType, currentDueDate)` gives for the borrower's
   membership type: the loan period counted from the current due date, then moved forward to the
   next open day. The renewal count goes up by one. The borrow date does not change. `renew`
   returns the updated loan, and `Loan.dueOn()` and `Loan.renewals()` reflect the renewal. A new
   loan has 0 renewals. A refused renewal changes nothing.

**Safe under concurrent use**

8. Every public `LoanService` method may be called from many threads at once on the same
   instance. The outcome must be the same as if the calls had run one at a time in some order.
   In particular:
   - A copy is never in two active loans. When several threads check out the same available copy
     at once, exactly one succeeds and the others get `CopyUnavailableException`.
   - When n members call `checkoutAny` at once for a book with k available copies and n > k,
     exactly k succeed, each with a different copy. The others get `CopyUnavailableException`.
   - A member never goes over their limit. Concurrent checkouts by one member succeed exactly as
     many times as their remaining allowance. The rest get `LoanLimitExceededException`.
   - Concurrent renewals of one loan succeed at most twice in total. The others are refused with
     `LIMIT_REACHED`.
9. Loan ids stay `L-1`, `L-2`, `L-3`, ... in the order loans are made. Only successful checkouts
   take a number, so after any mix of concurrent successful and failed checkouts, the ids in use
   are exactly `L-1` to `L-n` for n successful checkouts, with no gaps or repeats.
10. Books, copies and members are set up before concurrent use begins. Only `LoanService` calls
    need to be thread-safe. Calls to `Catalog` and `MemberRegistry` mutators are not made at the
    same time as `LoanService` calls.

**Loan-history export**

11. `exportHistory(from, to)` returns CSV text for every loan, active or returned, whose borrow date
    is between `from` and `to` inclusive. It throws `IllegalArgumentException` when `from` is
    after `to`.
12. The first line is exactly
    `loan_id,member_id,book_id,copy_id,title,borrowed_on,due_on,returned_on,renewals`.
    There is one line per loan after it. Every line, including the last, ends with `\n`. With no
    loans in range, the result is the header line alone.
13. `title` is the book's title from the catalog. Dates are ISO-8601 (`2024-10-01`), and
    `due_on` is the current due date after any renewals. `returned_on` is empty for a loan that
    is still out. `renewals` is the renewal count as a plain integer.
14. A field that contains a comma, a double quote, a carriage return or a line feed is written
    inside double quotes, and each double quote inside it is doubled. Any other field is written
    as it is.
15. Rows are ordered by `borrowed_on` ascending, then by `member_id` in plain `String` ordering,
    then by the loan's number ascending **as a number**. So `L-9` comes before `L-10`.

## Interface

All in package `com.example.library`, under `src/main/java/com/example/library/`:

- `MembershipType` gains `public int maxActiveLoans()`.
- `Loan` gains `public int renewals()`.
- New file `LoanLimitExceededException.java`:
  ```java
  public class LoanLimitExceededException extends LibraryException
  ```
- New file `RenewalRefusedException.java`:
  ```java
  public class RenewalRefusedException extends LibraryException {
      public enum Reason { NOT_ACTIVE, OVERDUE, LIMIT_REACHED, BOOK_RESERVED }
      public Reason reason()
  }
  ```
- `LoanService` gains:
  ```java
  public Loan checkoutAny(String memberId, String bookId)
  public Loan renew(String loanId)
  public String exportHistory(LocalDate from, LocalDate to)
  ```
  The behaviour of the existing `checkout` changes as described above. The constructor and the
  other existing methods keep their signatures, including `reserve`, `cancelReservation` and
  `reservationsFor`, whose behaviour is unchanged.

## Acceptance criteria

- [ ] Given many threads sharing one `LoanService`, When they check out copies at the same time, Then no copy is in two active loans, no member goes over their membership's limit, and loan ids run from `L-1` with no gaps or repeats
- [ ] Given an active loan that is not overdue, has been renewed fewer than two times and whose book has no reservations, When it is renewed, Then its due date is extended from the current due date and its renewal count goes up by one
- [ ] Given loans borrowed within a date range, When `exportHistory` is called for that range, Then it returns CSV with the fixed header line and one row per loan in a stable order

The numbered rules under What to build are part of these criteria.

## Out of scope

- Making `Catalog` and `MemberRegistry` mutators safe to call at the same time as `LoanService` calls.
- Changing the behaviour of `reserve`, `cancelReservation` or `reservationsFor`.

## Blocked by

None.
