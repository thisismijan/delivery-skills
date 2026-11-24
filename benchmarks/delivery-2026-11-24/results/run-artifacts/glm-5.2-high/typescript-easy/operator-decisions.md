# Operator decisions for LOCAL-1 draft

## Step 5a — Test seam approval

Question: Which test seams prove `Board.columnCounts()`?

Answer (taken as a careful operator would, default/recommended option): use the
existing public unit-test seam in `test/board.test.ts` (construct a `Board`
via `makeBoard`, call `board.columnCounts()`, assert on the returned
`ColumnCount[]`). This is the highest stable public seam already used for
every other `Board` behaviour, so it is preferred over a new seam.

What it catches: the returned array's length and order, each entry's
`columnId`, `name`, `count`, `wipLimit`, and `atLimit`, including empty
columns and columns without a limit. It also catches "records nothing and
changes nothing" by asserting `board.events.size` is unchanged before and
after the call and that `board.columns`/`board.size` are unchanged.

What it misses: nothing relevant — `columnCounts()` is a pure read with no
system boundary, so no controlled fake is needed.

Coverage limits: the seam covers all three acceptance criteria and all six
numbered rules. No system boundary needs a controlled fake.
