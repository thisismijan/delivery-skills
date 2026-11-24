# Operator decisions

## Test seams

Question: Approve the proposed test seam: exercise all borrowing, renewal, concurrency, exception-ordering, and CSV scenarios through the existing public `LoanService` API in JUnit, using the existing `MutableClock` as the controlled time boundary and real in-memory collaborators?

Answer: Approved. This is the highest stable public seam and the smallest complete proof. It catches observable coordination failures across `LoanService`, `Catalog`, `LoanRepository`, `ReservationQueue`, `Loan`, membership limits, due-date policy, and CSV output. It does not independently prove private locking mechanics or helper implementations, which are intentionally left as implementation details. The controlled clock makes overdue and renewal dates deterministic; thread barriers and executors control concurrent starts without replacing the real in-memory domain objects.

Rejected seam option: Separate lower-level tests for repositories, queues, loan mutation, CSV helpers, and lock internals. Those tests could localize defects but would miss atomicity across collaborators and would couple the suite to implementation details, so they are not required for acceptance.
