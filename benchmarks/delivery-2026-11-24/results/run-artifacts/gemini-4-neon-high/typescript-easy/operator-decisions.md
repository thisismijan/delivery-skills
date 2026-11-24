# Operator Decisions

## Step 5a: Test seam approval for LOCAL-1

**Question:** Approve the proposed test seam for `LOCAL-1` (`Board.columnCounts()`): test through the existing public `Board` API seam (`src/index.ts` / `src/board.ts`, using `makeBoard` from `test/helpers.ts` with `manualClock` and asserting against `board.columnCounts()`, board mutation methods, `board.snapshot()`, and `board.events`) to cover all scenarios without adding any new test seam or fake.

**Decision:** Approved (recommended default). The existing public `Board` API imported via `src/index.ts` is the highest stable public seam, covers every acceptance criterion and numbered rule without widening scope, and requires no new fakes or test-only hooks.
