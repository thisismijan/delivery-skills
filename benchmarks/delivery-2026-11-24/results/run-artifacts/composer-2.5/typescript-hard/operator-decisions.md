# Operator decisions (benchmark)

## Test seam approval (step 5a)

**Question:** Which test seams should prove undo/redo behaviour for LOCAL-1?

**Answer:** Approve the recommended set: extend `test/board.test.ts` as the primary seam for board state, limits, column clears, and WIP-exemption behaviour; extend `test/events.test.ts` for `history.undone` / `history.redone` event shape and isolation from `task.*` events. No new test files.