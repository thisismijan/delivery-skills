**Files changed:** `src/test/java/com/example/library/ReservationHoldTest.java`.
**Scaffold:** `src/main/java/com/example/library/Hold.java` declares `Hold`; `src/main/java/com/example/library/ReservationNotAllowedException.java` declares `ReservationNotAllowedException`; `src/main/java/com/example/library/CopyStatus.java` declares `ON_HOLD`; `src/main/java/com/example/library/LoanService.java` declares `holdOn` and `holdsFor`.
**Scenarios covered:** Unknown member cannot reserve.
**Scenarios covered:** Unknown book cannot be reserved.
**Scenarios covered:** Duplicate reservation is rejected.
**Scenarios covered:** Available copy prevents reservation.
**Scenarios covered:** Active borrower cannot reserve the same book.
**Scenarios covered:** Unavailable book can be reserved.
**Scenarios covered:** A hold for another member does not prevent queuing.
**Scenarios covered:** First queued member receives returned copy.
**Scenarios covered:** Return without queue.
**Scenarios covered:** Late return with a waiting member.
**Scenarios covered:** Other member cannot borrow held copy.
**Scenarios covered:** Later queued member cannot borrow held copy.
**Scenarios covered:** Hold remains active on expiry date.
**Scenarios covered:** Held copy is collected.
**Scenarios covered:** Expired hold passes to next member.
**Scenarios covered:** Multiple elapsed windows are reconciled.
**Scenarios covered:** Expired hold with no remaining queue.
**Scenarios covered:** Unrelated service call advances an expired hold, including each public `LoanService` operation.
**Scenarios covered:** Catalog reflects the last service reconciliation.
**Scenarios covered:** Query copy with active hold.
**Scenarios covered:** Query copy without hold.
**Scenarios covered:** Query unknown copy.
**Scenarios covered:** Member holds are sorted deterministically.
**Scenarios covered:** Member has no holds.
**Scenarios covered:** Query holds for unknown member.
**Reused:** The public `LoanService` seam, real in-memory collaborators, existing `MutableClock`, and existing JUnit assertion style.
**Skipped:** none.
**Decisions:** Used `c10` and `c2` to prove plain string ordering because the spec did not prescribe fixture identifiers.
**Not checked:** Test compilation and runtime results were not available to this role.
**Residual risks:** none.
