# Operator decisions

No operator questions arose before the red gate stopped the stage.
# Operator decisions

## Test seam approval

Question: Approve the existing `LoanService` public API as the primary test seam, using the real in-memory `Catalog`, `MemberRegistry`, `DueDatePolicy`, `FineCalculator`, reservation, and loan components, with `MutableClock` as the controlled time boundary and public `Catalog` reads for copy status?

Answer: Approved. This is the highest stable public seam and the smallest complete proof. It catches reservation eligibility, return-to-hold transitions, queue order, held-copy checkout restrictions, chained expiry, status changes, fine preservation, query validation, and sorting through observable behavior. It misses persistence and concurrent access, which are not capabilities of the current in-memory system. Lower-level repository or queue tests were not selected because they would duplicate implementation details without proving the `LoanService` contract.
