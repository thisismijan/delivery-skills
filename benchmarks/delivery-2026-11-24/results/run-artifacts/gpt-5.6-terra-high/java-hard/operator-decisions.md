# Operator decisions

## LOCAL-1 test seams

Question: Approve the smallest complete test seam set for reservation holds?

Answer: Approved. Exercise the behavior through the existing public `LoanService` API in the existing JUnit tests, inspect copy state through `Catalog`, and use the existing `MutableClock` as the controlled time boundary. This catches public reservation, return, checkout, expiry, and hold-query behavior without coupling tests to new private storage. It does not prove concurrent callers or real scheduler behavior; neither is part of the in-memory service contract. No new seam is needed.
