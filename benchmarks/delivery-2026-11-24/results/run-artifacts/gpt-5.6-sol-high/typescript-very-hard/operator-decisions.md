# Operator decisions

## LOCAL-1 test seams

**Question:** Approve the smallest complete test seam set before OpenSpec authoring?

**Answer:** Approved. Use the existing public `Board` API seam in `test/board.test.ts` for blocker operations, cycle rejection, finish guards, ordering, deletion cleanup, and dependency events. It catches observable domain behavior and state or event regressions, but it does not prove JSON migration and validation. Use the existing persistence API seam in `test/persistence.test.ts` for version 2 serialization, version 1 migration, round trips, invalid dependency graphs, unsupported versions, immutability, no-load-events, and loading finished tasks with unfinished blockers. It catches document-boundary behavior, but it does not independently prove interactive move ordering or event semantics. Together these are the fewest existing stable public seams that cover every criterion. The existing manual clock is the only controlled fake needed for deterministic event timestamps.
