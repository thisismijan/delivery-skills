# Operator decisions

No operator decisions were required.
# Operator decisions

## LOCAL-1 test seams

Question: Which test seam should the draft use: the public package barrel exercised by the existing board test suite, or the lower-level `src/board.ts` module directly?

Answer: Approve the public package barrel seam. Exercise `Board.columnCounts()` through `src/index.ts` in `test/board.test.ts`, with `bun test` proving ordered counts, WIP-limit status, current-state updates, and event-log immutability, and `bun run typecheck` proving the `ColumnCount` export. This is the highest stable public seam and the smallest complete proof. It misses web-client rendering and persistence round trips, which are outside scope. No system boundary needs a fake because the board and event log are deterministic in-memory components.
