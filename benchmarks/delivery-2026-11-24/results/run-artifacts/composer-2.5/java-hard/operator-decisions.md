# Operator decisions (benchmark)

## Test seam approval (step 5a)

**Question:** Which test seams should prove reservation holds end to end?

**Answer:** Approve extending the existing JUnit integration tests on `LoanService` (`LoanServiceTest` and `ReservationTest`) with `MutableClock` as the only test seam. No new test-only facades or repository-level unit tests. This seam catches reserve/return/checkout/hold expiry through the public lending API; it does not isolate internal hold storage, which is acceptable because behaviour is only exposed through `LoanService`.