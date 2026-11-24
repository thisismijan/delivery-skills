# Report how many tasks each column holds

## Why

The board header in the web client shows a count under every column name, and
highlights a column once it has filled its work-in-progress limit. Today the
client builds this by calling `tasksIn` once per column and counting, and it
works out the limit check itself. It has already got the check wrong once
(it highlighted columns with no limit). The board should answer this directly.

## What should happen

`Board` gets a `columnCounts()` method that returns one entry per column, in
the board's column order, saying how many tasks the column holds and whether
it has reached its WIP limit.

## Acceptance criteria

1. `columnCounts()` returns exactly one entry per column on the board, in the
   same order as `board.columns`, including columns that hold no tasks (their
   `count` is `0`).
2. Each entry's `columnId` and `name` are the column's id and current name, and
   `count` is the number of tasks currently in that column.
3. `wipLimit` is the column's current WIP limit, or `null` when it has none.
4. `atLimit` is `true` when the column has a WIP limit and its count is equal to
   or greater than that limit (a limit lowered below the current count leaves
   the column over its limit, which also counts as at the limit). It is `false`
   for every column without a limit, whatever its count.
5. The result reflects the board at the moment of the call: creating, moving,
   or deleting tasks, and adding or renaming columns, are all reflected in the
   next call.
6. Calling `columnCounts()` records nothing in the event log and does not
   change the board.

## Interface

In `src/board.ts`:

```ts
export interface ColumnCount {
  columnId: string;
  name: string;
  count: number;
  wipLimit: number | null;
  atLimit: boolean;
}

class Board {
  columnCounts(): ColumnCount[];
}
```

`ColumnCount` is also exported from `src/index.ts` (which re-exports
everything in `src/board.ts`).
