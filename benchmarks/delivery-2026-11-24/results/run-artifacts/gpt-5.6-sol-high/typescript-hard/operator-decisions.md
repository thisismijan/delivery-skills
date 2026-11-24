# Operator decisions

## Test seam approval

**Question:** Approve the existing public library seam: exercise `Board` task operations, `undo()`, `redo()`, `canUndo()`, `canRedo()`, snapshots, and `board.events`, with loaded-board cases entering through `Board.fromSnapshot`, `parseBoard`, and `fromDocument`; control time and generated IDs through the existing `BoardOptions` fakes?

**Answer:** Approved. This is the recommended smallest complete proof. It catches exact task fields, timestamps, identifiers, column ordering, history branching and limits, WIP-limit restoration, load/reset behaviour, and emitted event shape without coupling tests to private history storage. It intentionally does not cover web keyboard handling, which is out of scope, or private stack representation.
