# Operator Decisions

## Step 5a — Test seam decision (LOCAL-1)

- **Question:** Approve the proposed test seam for `LOCAL-1`: use the existing public `LoanService` API paired with real `Catalog`, `MemberRegistry`, `DueDatePolicy`, `FineCalculator`, and the existing `MutableClock` fake (`java.time.Clock`) — asserting copy status via `Catalog` and reservations/holds/loans via `LoanService` — rather than introducing a new internal `HoldManager` seam or an explicit `expireHolds()` method.
- **Decision:** Approved the recommended default seam (`LoanService` + `Catalog` + `MemberRegistry` + `MutableClock`). It is the existing, highest stable public seam that covers 100% of the ticket's acceptance criteria and numbered rules without widening the public interface or adding speculative abstractions.
