# Operator decisions (benchmark)

## Test seam approval (step 5a)

**Question:** Which test seams should prove the three acceptance criteria?

**Answer:** Approve the default seam set aligned with existing library tests:
- `test/board.test.ts` for dependency graph operations, cycle refusal, blocked moves into done columns, and `nextActionable()` ordering.
- `test/persistence.test.ts` and `test/events.test.ts` for schema version 2 round trips, migration from version 1, load-time validation, and dependency events.

These are the highest stable public seams (`Board` methods and persistence entry points). They catch all stated behaviours and miss only out-of-scope UI concerns.