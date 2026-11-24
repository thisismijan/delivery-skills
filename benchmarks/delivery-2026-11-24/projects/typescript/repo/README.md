# taskboard

A small task-tracking library. A board has ordered columns; tasks live in a
column at a position, carry assignees, tags, and a priority, and can be moved,
edited, filtered, and saved to JSON. Every change the board makes is recorded
in its event log.

```ts
import { Board, filterTasks, serializeBoard, parseBoard } from "./src";

const board = new Board(); // columns: todo, doing, done
const task = board.createTask({ title: "Fix login", assignees: ["@alice"], tags: ["#bug"] });
board.moveTask(task.id, "doing");

filterTasks(board.allTasks(), { assignee: "alice", tag: "bug" });

const saved = serializeBoard(board);
const restored = parseBoard(saved);
```

## Modules

| Module | What it holds |
| --- | --- |
| `src/task.ts` | The `Task` shape, priorities, and normalization of titles, tags, and assignees |
| `src/board.ts` | `Board`: columns, WIP limits, creating, editing, moving, and deleting tasks |
| `src/filter.ts` | `filterTasks`, `sortTasks`, and `groupByAssignee` |
| `src/persistence.ts` | JSON documents with a schema version: `serializeBoard`, `parseBoard` |
| `src/events.ts` | `EventLog`: numbered, timestamped board events with subscribers |
| `src/clock.ts` | `Clock`, `systemClock`, and `manualClock` for tests |
| `src/errors.ts` | `TaskboardError` and its subclasses |

## Conventions

- Tasks returned by the board are copies. Change a task through the board.
- Task ids default to `T-<number>`, where the number is the task's creation
  sequence on the board. Numbers are never reused, including after a delete or
  a reload.
- Tags and assignees are stored lower-case, without a leading `#` or `@`.
- An edit or move that changes nothing records no event and leaves `updatedAt`
  alone.

## Development

Requires [Bun](https://bun.sh) 1.4.2.

```sh
bun install                    # typescript and the bun type definitions
bun test                       # run the test suite
./node_modules/.bin/tsc --noEmit   # type check (strict)
```
