# Undo and redo for task operations

## Context

People drag the wrong card, delete a task by accident, or overwrite a title,
and the only way back today is to redo the work by hand. The web client wants
Ctrl+Z / Ctrl+Shift+Z on the board. The history has to live in the library so
that every client gets the same behaviour, including the awkward cases such as
bringing a deleted task back to exactly where it was.

## User stories

- As a board user, I want to undo and redo my task operations, so that I can reverse a wrong drag, an accidental delete, or an overwritten title without redoing the work by hand.

## What to build

The board keeps a history of the task operations it has performed and can step
backwards (undo) and forwards again (redo) through it.

**What is recorded**

- Each call to `createTask`, `editTask`, `moveTask`, or `deleteTask` that
  succeeds and changes the board is recorded as one operation.
- An operation that throws is not recorded and leaves the history (including
  redo) exactly as it was.
- An operation that changes nothing (an edit whose values equal the current
  ones, or a move to the task's current column and position) is not recorded
  and leaves the history (including redo) exactly as it was.
- `undo()` and `redo()` are not operations themselves: undoing twice steps back
  two operations.

**Undo**

- `undo()` reverts the most recent recorded operation that has not been undone
  and returns `true`. The board returns exactly to its state before that
  operation: every task's fields (including `updatedAt`), every task's column,
  and the order of tasks in every column.
- Undoing a create removes the task. Its number is not given back: the next
  task created still gets a new, higher number and id.
- Undoing a delete brings the task back with all of its fields, in the column
  it was deleted from, at the position it had in that column.
- Undoing a move puts the task back in the column and at the position it had
  before the move.
- Undoing an edit restores the previous values of the edited fields and the
  previous `updatedAt`.
- When there is nothing to undo, `undo()` returns `false` and changes nothing.

**Redo**

- `redo()` re-applies the most recently undone operation and returns `true`.
  The board returns exactly to its state just after that operation, including
  the same task id, number, and timestamps the operation originally produced.
  Redo does not read the clock.
- Any new recorded operation clears everything that could be redone.
- When there is nothing to redo, `redo()` returns `false` and changes nothing.

**Limits and resets**

- The board keeps at most `historyLimit` operations available to undo. When a
  new operation would exceed the limit, the oldest one is dropped and can no
  longer be undone. The limit is a board option and defaults to `100`. A limit
  of `0` means nothing is ever recorded. A limit that is not a whole number of
  `0` or more is rejected with `ValidationError` when the board is constructed.
- Every successful call to `addColumn`, `renameColumn`, `setWipLimit`, or
  `removeColumn` clears both the undo and redo history.
- A board built by `Board.fromSnapshot` or loaded with `parseBoard` or
  `fromDocument` starts with an empty history.
- Undo and redo are not subject to WIP limits: they restore the earlier state
  even when that puts a column over its current limit.

**Events**

- A successful `undo()` records exactly one event,
  `{ type: "history.undone", operation, taskId }`, and a successful `redo()`
  records exactly one `{ type: "history.redone", operation, taskId }`, where
  `operation` is `"create"`, `"edit"`, `"move"`, or `"delete"` (the kind of
  the operation being undone or redone) and `taskId` is the task it affected.
  They record no `task.*` events.
- `undo()` or `redo()` returning `false` records nothing.

Rules:

1. Undo and redo of create, edit, move, and delete restore the exact board
   states described above.
2. A deleted task comes back to its original column and position.
3. A new operation clears redo; a failed or no-op operation does not.
4. The history limit (default 100, `0` disables, invalid values rejected) is
   honoured, dropping the oldest operations first.
5. Column changes clear the history; loaded boards start empty.
6. Undo and redo ignore WIP limits.
7. Undo and redo record the `history.undone` / `history.redone` events and no
   others.
8. `canUndo()` and `canRedo()` report whether `undo()` and `redo()` would
   return `true`.

## Interface

In `src/board.ts`:

```ts
export interface BoardOptions {
  clock?: Clock;
  idForNumber?: (taskNumber: number) => string;
  /** Maximum number of operations kept for undo. Defaults to 100. */
  historyLimit?: number;
}

class Board {
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
}
```

In `src/events.ts`:

```ts
export type HistoryOperation = "create" | "edit" | "move" | "delete";

export type BoardEvent =
  | /* ...the existing variants... */
  | { type: "history.undone"; operation: HistoryOperation; taskId: string }
  | { type: "history.redone"; operation: HistoryOperation; taskId: string };
```

`ValidationError` is the existing class in `src/errors.ts`.

## Acceptance criteria

- [ ] Given a board after a create, edit, move, or delete, When `undo()` and then `redo()` are called, Then the board returns exactly to its state before and then just after the operation, recording only the history events
- [ ] Given undone operations, When a new operation succeeds, Then redo is cleared, while a failed or no-op operation leaves the history exactly as it was
- [ ] Given a history limit, a column change, or a loaded board, When operations are undone, Then only the newest operations up to the limit are available and column changes or loading leave the history empty

The numbered rules under What to build are part of these criteria.

## Out of scope

- Undoing or redoing column operations.
- Keyboard shortcut handling in the web client.

## Blocked by

None.
