# Task dependencies, a work order, and schema version 2

## Context

Teams keep writing "blocked by T-12" in task descriptions. Nothing checks it, so
tasks get dragged to Done while the work they depend on is still open, and
nobody can ask the board which task to pick up next. We want real
dependencies: a task can be blocked by other tasks, the board refuses to finish
a task whose blockers are unfinished, and it can list the open work in an
order that respects those dependencies and our priorities.

Dependencies have to survive a save and reload, so the saved JSON format moves
from schema version 1 to version 2. Boards saved by the current release
(version 1) must still load.

## User stories

- As a team member, I want tasks to record what blocks them and the board to suggest a work order, so that nothing is finished before its blockers and I know which task to pick up next.

## What to build

**Terms**

- A task is **finished** when it is in a column whose `done` flag is `true`,
  and **unfinished** otherwise. A board can have any number of done columns,
  with any ids.
- "A is blocked by B" means A waits on B. B is one of A's **blockers**.

**Managing blockers**

- `addBlocker(taskId, blockerId)` makes `taskId` blocked by `blockerId`.
  Both must be tasks on the board, otherwise `NotFoundError`. Adding a blocker
  that is already there does nothing (no error, no event). Adding a blocker
  does not check or change any task's column: a task that is already finished
  stays where it is.
- `blockersOf(taskId)` lists the task's blockers in the order they were added.
- `unfinishedBlockers(taskId)` lists, in the same order, only the blockers that
  are unfinished.
- `dependentsOf(taskId)` lists the tasks that are blocked by `taskId`, ordered
  by task `number` (created earliest first).
- `removeBlocker(taskId, blockerId)` removes the link and returns `true`, or
  returns `false` when there was no such link. `taskId` must be a task on the
  board, otherwise `NotFoundError`.
- Deleting a task removes it from every other task's blockers (deleting a
  blocker unblocks the tasks waiting on it). `deleteTask` records only its
  usual `task.deleted` event.
- `blockersOf`, `unfinishedBlockers`, `dependentsOf`, and `removeBlocker` throw
  `NotFoundError` for an unknown `taskId`.

**Cycles**

- A link that would make a task wait, directly or through other tasks, on
  itself is refused with `DependencyCycleError`, and the board is unchanged.
  This includes a task blocking itself. Cycles are refused whether or not the
  tasks involved are finished.
- The error's `cycle` property is the path of task ids the new link would
  close, written along "is blocked by" links: it starts with `taskId`, then
  `blockerId`, then each next blocker, and ends with `taskId` again. A task
  blocking itself gives `[taskId, taskId]`. If several such paths exist, any
  one of them may be reported.

**Finishing a task**

- Moving a task from an unfinished column into a done column is refused with
  `BlockedTaskError` while the task has any unfinished blockers. The error's
  `taskId` is the task, and `blockers` is `unfinishedBlockers(taskId)` at the
  time of the move. The board is unchanged and no event is recorded. This check
  comes before the WIP limit check: a blocked move into a full done column
  throws `BlockedTaskError`.
- Moves into unfinished columns are never refused for dependency reasons.
- A task that is already in a done column may be reordered within it or moved
  to another done column, whatever its blockers.
- Moving a blocker out of a done column does not move or otherwise affect the
  tasks waiting on it.

**The work order**

`nextActionable()` returns every unfinished task exactly once (finished tasks
are left out) in the order they should be worked on, built one task at a time:

1. A task is *ready* when every one of its unfinished blockers is already in
   the list. Finished blockers are ignored.
2. At each step the next task is the ready task with the highest priority
   (`urgent`, then `high`, then `medium`, then `low`). Among ready tasks of the
   same priority, the one with the lowest `number` (created earliest) comes
   first.

A task's priority affects only when it is picked among ready tasks; it does not
raise the priority of its blockers. Task ids, columns, and positions on the
board do not affect the order. An empty board, or one where every task is
finished, gives `[]`.

**Events**

`addBlocker` records `{ type: "dependency.added", taskId, blockerId }` when it
adds a link, and `removeBlocker` records
`{ type: "dependency.removed", taskId, blockerId }` when it removes one.

**Persistence: schema version 2**

- `SCHEMA_VERSION` becomes `2`. `toDocument` and `serializeBoard` always write
  version 2, where every task document has a `blockedBy` array: the task's
  blockers in `blockersOf` order (empty when it has none).
- `migrateDocument(document)` takes a parsed document of version 1 or 2 and
  returns a version 2 document. For version 1 it returns a copy with
  `schemaVersion: 2` and `blockedBy: []` added to every task, every other field
  unchanged. For version 2 it returns an equal document. It never modifies its
  argument. It checks only what it needs: a document that is not an object, or
  has no `schemaVersion`, throws `PersistenceError`.
- The supported versions are the numbers `1` and `2`. Any other
  `schemaVersion` value, including the string `"1"` and `null`, throws
  `UnsupportedSchemaVersionError` from `migrateDocument`, `fromDocument`, and
  `parseBoard`.
- `fromDocument` and `parseBoard` accept both versions (version 1 documents load
  with no dependencies) and record no events. A version 2 document is
  rejected with `PersistenceError` when a task's `blockedBy` is missing or is
  not an array of strings, names a task that is not in the document, names the
  same blocker twice, or forms a cycle (including a task blocking itself).
- Loading does not apply the done-column rule: a finished task with unfinished
  blockers loads as it was saved.

Rules:

1. Blockers can be added, listed in order, and removed, with the stated events,
   and deleting a task unblocks the tasks waiting on it.
2. Every link that would close a cycle is refused with `DependencyCycleError`
   carrying the cycle path, including self-links and cycles through finished
   tasks.
3. Moving into a done column with unfinished blockers throws `BlockedTaskError`
   (before any WIP limit check); the other moves listed above are allowed.
4. `nextActionable()` follows the ready-then-priority-then-number rule exactly.
5. Saved documents are version 2 with `blockedBy`; version 1 documents migrate
   and load; invalid version 2 dependency data and unsupported versions are
   rejected with the stated errors.

## Interface

In `src/board.ts`, new methods on `Board`:

```ts
addBlocker(taskId: string, blockerId: string): void;
removeBlocker(taskId: string, blockerId: string): boolean;
blockersOf(taskId: string): string[];
unfinishedBlockers(taskId: string): string[];
dependentsOf(taskId: string): string[];
nextActionable(): Task[];
```

In `src/errors.ts`:

```ts
export class DependencyCycleError extends TaskboardError {
  readonly cycle: string[];
}

export class BlockedTaskError extends TaskboardError {
  readonly taskId: string;
  readonly blockers: string[];
}
```

In `src/events.ts`, two new `BoardEvent` variants:

```ts
| { type: "dependency.added"; taskId: string; blockerId: string }
| { type: "dependency.removed"; taskId: string; blockerId: string }
```

In `src/persistence.ts`:

```ts
export const SCHEMA_VERSION = 2;

export interface TaskDocument {
  // ...the existing fields...
  blockedBy: string[];
}

export interface BoardDocument {
  schemaVersion: 2;
  nextNumber: number;
  columns: ColumnDocument[];
  tasks: TaskDocument[];
}

export function migrateDocument(document: unknown): BoardDocument;
```

`toDocument`, `serializeBoard`, `fromDocument`, and `parseBoard` keep their
signatures. `NotFoundError`, `PersistenceError`, `UnsupportedSchemaVersionError`,
and `TaskboardError` are the existing classes in `src/errors.ts`.

## Acceptance criteria

- [ ] Given tasks linked by blockers, When a link would close a cycle or a task with unfinished blockers is moved into a done column, Then `DependencyCycleError` or `BlockedTaskError` is thrown and the board is unchanged
- [ ] Given a board of tasks with blockers and priorities, When `nextActionable()` is called, Then it lists every unfinished task once, each after its unfinished blockers, by priority and then by number
- [ ] Given a board with dependencies, When it is saved and loaded, Then it is written as version 2 with `blockedBy`, version 1 documents migrate and load, and invalid data or versions are rejected with the stated errors

The numbered rules under What to build are part of these criteria.

## Out of scope

- Showing dependencies or the work order in the web client.
- Reading dependencies out of task description text.

## Blocked by

None.
