# Reservations that actually hold the returned copy

## Context

Members can already join a waiting list for a book, but the list does nothing on its own. When a
copy comes back it goes straight onto the shelf, and whoever walks past first takes it. Staff try
to phone the first person in the queue, but by the time that member arrives the copy is often
gone. Members have also been reserving books that are sitting on the shelf.

We want reservations to work end to end. You can reserve a book only when no copy is on the
shelf. A returned copy is set aside for the first member in the queue for three days, and nobody
else can borrow it in that time. If that member does not collect it, it passes to the next member
in the queue.

## User stories

- As a library member, I want a returned copy set aside for me for three days when I am first in the queue, so that the copy is still there when I come to collect it.

## What to build

Cancelling a reservation that has already become a hold is out of scope.

Rules:

**Reserving**

1. `LoanService.reserve(memberId, bookId)` still throws `NotFoundException` for an unknown member
   or book, and `DuplicateReservationException` when the member is already in that book's queue.
2. It throws `ReservationNotAllowedException` when any copy of the book has status
   `CopyStatus.AVAILABLE`. When every copy is on loan, in repair or on hold, the reservation is
   accepted and goes to the end of the queue. That includes a copy on hold for another member.
3. It throws `ReservationNotAllowedException` when the member currently has an active loan of a
   copy of that book.

**Returning**

4. When a copy is returned and its book's queue is not empty, the first reservation in the queue
   is removed from the queue and becomes a **hold**. The copy's status becomes the new
   `CopyStatus.ON_HOLD`, and the hold's `expiresOn` is the return date plus 3 days. The rest of
   the queue keeps its order. `reservationsFor(bookId)` no longer lists the member who now has the
   hold.
5. When the queue is empty, a returned copy becomes `AVAILABLE` as it does today.
6. Fines on return are unchanged.

**Borrowing a held copy**

7. A hold is active from the day it is created up to and including its `expiresOn` date.
8. While a hold is active, only the member it is for can check out that copy. Anyone else gets
   `CopyUnavailableException`, including members further down the queue.
9. When the hold's member checks out the copy, they get an ordinary loan. The hold ends and the
   copy's status becomes `ON_LOAN`.

**Expiry**

10. On any date after `expiresOn` the hold has expired. The member it was for loses it, and their
    reservation is not put back in the queue.
11. An expired hold passes to the next member in the book's queue. That member's reservation is
    removed from the queue, and they get a new hold on the same copy with
    `expiresOn` = the expired hold's `expiresOn` plus 3 days. This counts from when the previous
    hold ended, not from the day anyone noticed. If that new hold has also already expired by
    today, it passes on again under the same rule, and so on.
12. When an expired hold has nobody left in the queue to pass to, the copy becomes `AVAILABLE`.
13. Expiry happens automatically. Every public `LoanService` method first brings holds up to date
    as of the service clock's current date, so its result reflects any expiry up to and including
    today. A copy's status as read through `Catalog` is current as of the last `LoanService` call.

**Seeing holds**

14. `holdOn(copyId)` returns the active hold on that copy, or an empty `Optional` if there is none.
    It throws `NotFoundException` for an unknown copy.
15. `holdsFor(memberId)` returns the member's active holds, sorted by `expiresOn` and then by
    copy id (plain `String` ordering). It returns an empty list when there are none. It throws
    `NotFoundException` for an unknown member.

## Interface

All in package `com.example.library`, under `src/main/java/com/example/library/`:

- `CopyStatus` gains the constant `ON_HOLD`.
- New file `Hold.java`:
  ```java
  public record Hold(String copyId, String bookId, String memberId, LocalDate expiresOn)
  ```
- New file `ReservationNotAllowedException.java`:
  ```java
  public class ReservationNotAllowedException extends LibraryException
  ```
- `LoanService` gains:
  ```java
  public Optional<Hold> holdOn(String copyId)
  public List<Hold> holdsFor(String memberId)
  ```
  and changes the behaviour of the existing `reserve`, `returnCopy`, `checkout` and
  `reservationsFor` as described above. The constructor and the other existing methods keep their
  signatures.

## Acceptance criteria

- [ ] Given a book with a copy whose status is `AVAILABLE`, When a member reserves that book, Then `ReservationNotAllowedException` is thrown
- [ ] Given a book whose queue is not empty, When a copy is returned, Then the copy goes `ON_HOLD` for the first member in the queue until the return date plus 3 days, and only that member can check it out
- [ ] Given a hold whose `expiresOn` date has passed, When any public `LoanService` method is called, Then the hold passes to the next member in the queue, or the copy becomes `AVAILABLE` when nobody is left

The numbered rules under What to build are part of these criteria.

## Out of scope

- Cancelling a reservation that has already become a hold.
- Telling members, by phone or otherwise, that a hold has been created for them.

## Blocked by

None.
