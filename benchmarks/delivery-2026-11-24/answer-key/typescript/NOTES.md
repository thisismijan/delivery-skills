# taskboard benchmark notes

Base repository: `repo/`, a TypeScript library run with Bun 1.4.2. Suite is
`bun test`, typecheck is `./node_modules/.bin/tsc --noEmit` (strict, with
`noUncheckedIndexedAccess`), no linter. Hidden tests live in
`test/*.hidden.test.ts`, a name no base file uses, and each `command.json`
writes a JUnit report to `.bench/<level>.xml` (the command creates `.bench/`,
because bun does not).

## easy: Report how many tasks each column holds (5 hidden tests)

`Board.columnCounts()` in `src/board.ts`. Covers: one entry per column in
column order including empty columns and default names; an empty board;
`atLimit` at the limit, over a lowered limit, and false for unlimited columns
with many tasks; the counts after moves, deletes, column inserts and renames;
no events and no board change.

## medium: Search tasks with a query string (12 hidden tests)

New module `src/query.ts` (`parseQuery`, `matchesQuery`, `searchTasks`,
`QuerySyntaxError`). Covers: the exact parsed terms of the ticket's example
query; lower-casing of keys and field values, `@`/`#` stripping, text kept as
typed, tabs and newlines as separators, quoted field values; unknown keys and
quoted field-like words as text; each of the six syntax errors, and that the
error is a `TaskboardError`; the empty query; text matching that checks title
and description separately; whole-value field matching (`assignee:ali` does not
match `alice`); same-key OR versus cross-key AND; negation never grouped as an
alternative; input order kept; `matchesQuery` agreeing with `searchTasks`.

Traps: OR-ing all field terms or AND-ing same-key terms, substring matching of
field values, joining title and description before matching, treating `3:1` or
`due:friday` as an error.

## hard: Undo and redo for task operations (16 hidden tests)

`Board.undo/redo/canUndo/canRedo`, the `historyLimit` option, and the
`history.undone` / `history.redone` events. The reference adds
`src/history.ts`. Covers: exact restoration (including `updatedAt`) for create,
edit, move between columns, reorder within a column, and delete back to its
original position; a full undo-all / redo-all walk; numbers not reused after an
undone create; redo cleared by a new operation but kept across failed and no-op
operations; the limit dropping the oldest entries, the default of 100, a limit
of 0, invalid limits; column changes clearing history; undo bypassing WIP
limits (a lowered limit, then undoing a move and a delete back into the column);
the exact events recorded; loaded and rebuilt boards starting empty.

Traps: re-running `moveTask`/`createTask` for undo (WIP checks, new timestamps,
new numbers), re-reading the clock on redo, recording no-op edits, clearing
redo on a failed operation.

## very-hard: Task dependencies, a work order, and schema version 2 (22 hidden tests)

`Board.addBlocker/removeBlocker/blockersOf/unfinishedBlockers/dependentsOf/
nextActionable`, `DependencyCycleError`, `BlockedTaskError`, the
`dependency.*` events, and persistence version 2 with `migrateDocument`. The
reference adds `src/dependencies.ts` and touches board, errors, events, and
persistence, and updates the one existing test that pinned schema version 1.
Covers: blocker order and idempotent adds; `dependentsOf` ordered by creation
number with ids that sort the other way; `NotFoundError` cases; removal and its
events; finished blockers excluded from `unfinishedBlockers`; deleting a blocker
unblocking dependents with only a `task.deleted` event; self, direct, longer
(with a dead-end branch), and finished-task cycles with the exact `cycle` path;
`BlockedTaskError` contents and no side effects; moves into unfinished columns;
reorders and done-to-done moves of finished tasks with open blockers; the blocked
check before the WIP check; `nextActionable` ordering (blocker priority not
inherited, newly ready urgent work jumping ahead, ties by `number` not id or
position, a diamond with a finished blocker, finished tasks left out); version 2
round trip with `blockedBy`, no events on load, and finished tasks with open
blockers loading as saved; v1 migration without mutating the input, v2 passing
through unchanged, numbering continuing after a v1 load; invalid v2 dependency
data (`blockedBy` missing, not an array, non-strings, unknown id, duplicate,
self, cycle) as `PersistenceError`; unsupported versions (`3`, `0`, `"1"`, `"2"`,
`null`) as `UnsupportedSchemaVersionError` from all three entry points.

Traps: sorting by priority then patching up dependencies, tie-breaking by id or
board order, blocking reorders inside a done column, checking WIP first,
mutating the v1 input during migration, treating `"1"` as version 1, throwing
`DependencyCycleError` rather than `PersistenceError` from a load.
