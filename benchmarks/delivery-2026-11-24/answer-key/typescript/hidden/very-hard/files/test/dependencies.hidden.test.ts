import { describe, expect, test } from "bun:test";
import { Board, type BoardOptions, type ColumnInput } from "../src/board";
import { manualClock } from "../src/clock";
import {
  BlockedTaskError,
  DependencyCycleError,
  NotFoundError,
  PersistenceError,
  TaskboardError,
  UnsupportedSchemaVersionError,
  WipLimitError,
} from "../src/errors";
import { fromDocument, migrateDocument, parseBoard, SCHEMA_VERSION, serializeBoard, toDocument } from "../src/persistence";
import type { Priority } from "../src/task";

const COLUMNS: ColumnInput[] = [
  { id: "todo" },
  { id: "doing" },
  { id: "shipped", done: true },
  { id: "archived", done: true },
];

function board(options: BoardOptions = {}, columns: ColumnInput[] = COLUMNS): Board {
  return new Board(columns, { clock: manualClock("2024-07-01T09:00:00.000Z", 1000), ...options });
}

/** Ids that sort in the opposite order to creation: 1 -> task-z, 2 -> task-y, ... */
const reversedIds = (n: number): string => `task-${String.fromCharCode(123 - n)}`;

function add(b: Board, title: string, priority: Priority = "medium", columnId = "todo"): string {
  return b.createTask({ title, priority, columnId }).id;
}

function caught(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

function titles(b: Board): string[] {
  return b.nextActionable().map((task) => task.title);
}

describe("managing blockers", () => {
  test("blockers are listed in the order added; re-adding is a no-op", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    const y = add(b, "Y");
    b.addBlocker(a, y);
    b.addBlocker(a, x);
    b.addBlocker(a, y);
    expect(b.blockersOf(a)).toEqual([y, x]);
    expect(b.blockersOf(x)).toEqual([]);
    expect(b.events.ofType("dependency.added").map((e) => [e.taskId, e.blockerId])).toEqual([
      [a, y],
      [a, x],
    ]);
  });

  test("dependentsOf lists waiting tasks by creation number", () => {
    const b = board({ idForNumber: reversedIds });
    const blocker = add(b, "Blocker");
    const first = add(b, "First", "low", "doing");
    const second = add(b, "Second", "urgent");
    b.addBlocker(second, blocker);
    b.addBlocker(first, blocker);
    b.moveTask(second, "todo", 0);
    expect(b.dependentsOf(blocker)).toEqual([first, second]);
    expect(b.dependentsOf(first)).toEqual([]);
  });

  test("unknown tasks raise NotFoundError and change nothing", () => {
    const b = board();
    const a = add(b, "A");
    expect(() => b.addBlocker(a, "missing")).toThrow(NotFoundError);
    expect(() => b.addBlocker("missing", a)).toThrow(NotFoundError);
    expect(() => b.blockersOf("missing")).toThrow(NotFoundError);
    expect(() => b.unfinishedBlockers("missing")).toThrow(NotFoundError);
    expect(() => b.dependentsOf("missing")).toThrow(NotFoundError);
    expect(() => b.removeBlocker("missing", a)).toThrow(NotFoundError);
    expect(b.removeBlocker(a, "missing")).toBe(false);
    expect(b.blockersOf(a)).toEqual([]);
    expect(b.events.size).toBe(1);
  });

  test("removeBlocker removes a link and reports whether it existed", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    const y = add(b, "Y");
    b.addBlocker(a, x);
    b.addBlocker(a, y);
    expect(b.removeBlocker(a, x)).toBe(true);
    expect(b.removeBlocker(a, x)).toBe(false);
    expect(b.removeBlocker(x, a)).toBe(false);
    expect(b.blockersOf(a)).toEqual([y]);
    expect(b.events.ofType("dependency.removed").map((e) => [e.taskId, e.blockerId])).toEqual([[a, x]]);
  });

  test("unfinishedBlockers leaves out finished blockers and keeps the order", () => {
    const b = board();
    const a = add(b, "A");
    const w = add(b, "W", "medium", "shipped");
    const x = add(b, "X");
    const y = add(b, "Y", "medium", "archived");
    const z = add(b, "Z", "medium", "doing");
    for (const blocker of [w, x, y, z]) b.addBlocker(a, blocker);
    expect(b.unfinishedBlockers(a)).toEqual([x, z]);
    b.moveTask(z, "archived");
    b.moveTask(w, "todo");
    expect(b.unfinishedBlockers(a)).toEqual([w, x]);
    expect(b.blockersOf(a)).toEqual([w, x, y, z]);
  });

  test("deleting a blocker unblocks the tasks waiting on it", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    const y = add(b, "Y");
    b.addBlocker(a, x);
    b.addBlocker(a, y);
    b.addBlocker(y, x);
    const mark = b.events.last()?.seq ?? 0;
    b.deleteTask(x);
    expect(b.events.since(mark).map((e) => e.type)).toEqual(["task.deleted"]);
    expect(b.blockersOf(a)).toEqual([y]);
    expect(b.blockersOf(y)).toEqual([]);
    b.moveTask(y, "shipped");
    expect(() => b.moveTask(a, "shipped")).not.toThrow();
    b.deleteTask(a);
    expect(b.dependentsOf(y)).toEqual([]);
  });
});

describe("cycles", () => {
  test("a task blocking itself is a cycle", () => {
    const b = board();
    const a = add(b, "A");
    const error = caught(() => b.addBlocker(a, a));
    expect(error).toBeInstanceOf(DependencyCycleError);
    expect(error).toBeInstanceOf(TaskboardError);
    expect((error as DependencyCycleError).cycle).toEqual([a, a]);
    expect(b.blockersOf(a)).toEqual([]);
  });

  test("a direct cycle is refused with its path and leaves the board unchanged", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    b.addBlocker(x, a);
    const events = b.events.size;
    const error = caught(() => b.addBlocker(a, x)) as DependencyCycleError;
    expect(error).toBeInstanceOf(DependencyCycleError);
    expect(error.cycle).toEqual([a, x, a]);
    expect(b.blockersOf(a)).toEqual([]);
    expect(b.blockersOf(x)).toEqual([a]);
    expect(b.events.size).toBe(events);
  });

  test("a longer cycle reports the path along blocked-by links", () => {
    const b = board();
    const [a, p, q, r, s] = ["A", "P", "Q", "R", "S"].map((title) => add(b, title)) as [string, string, string, string, string];
    b.addBlocker(p, q);
    b.addBlocker(q, s);
    b.addBlocker(q, r);
    b.addBlocker(r, a);
    const error = caught(() => b.addBlocker(a, p)) as DependencyCycleError;
    expect(error).toBeInstanceOf(DependencyCycleError);
    expect(error.cycle).toEqual([a, p, q, r, a]);
    expect(b.blockersOf(a)).toEqual([]);
    b.addBlocker(s, a);
    expect(b.blockersOf(s)).toEqual([a]);
  });

  test("cycles are refused even through finished tasks", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X", "medium", "shipped");
    const y = add(b, "Y", "medium", "archived");
    b.addBlocker(y, x);
    b.addBlocker(a, y);
    const error = caught(() => b.addBlocker(x, a)) as DependencyCycleError;
    expect(error).toBeInstanceOf(DependencyCycleError);
    expect(error.cycle).toEqual([x, a, y, x]);
  });
});

describe("finishing a task", () => {
  test("moving into a done column with unfinished blockers is refused", () => {
    const b = board();
    const a = add(b, "A", "medium", "doing");
    const x = add(b, "X");
    const y = add(b, "Y", "medium", "shipped");
    const z = add(b, "Z", "medium", "doing");
    b.addBlocker(a, x);
    b.addBlocker(a, y);
    b.addBlocker(a, z);
    const before = b.getTask(a);
    const events = b.events.size;
    const error = caught(() => b.moveTask(a, "archived")) as BlockedTaskError;
    expect(error).toBeInstanceOf(BlockedTaskError);
    expect(error).toBeInstanceOf(TaskboardError);
    expect(error.taskId).toBe(a);
    expect(error.blockers).toEqual([x, z]);
    expect(b.getTask(a)).toEqual(before);
    expect(b.positionOf(a)).toBe(0);
    expect(b.events.size).toBe(events);
  });

  test("unfinished columns never refuse, and done columns accept once blockers finish", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    b.addBlocker(a, x);
    b.moveTask(a, "doing");
    b.moveTask(a, "todo", 0);
    expect(b.getTask(a).columnId).toBe("todo");
    b.moveTask(x, "archived");
    b.moveTask(a, "shipped");
    expect(b.getTask(a).columnId).toBe("shipped");
  });

  test("a finished task can be reordered or moved between done columns whatever its blockers", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X", "medium", "shipped");
    const other = add(b, "Other", "medium", "shipped");
    b.addBlocker(a, x);
    b.moveTask(a, "shipped", 0);
    b.moveTask(x, "todo");
    expect(b.getTask(a).columnId).toBe("shipped");
    expect(b.unfinishedBlockers(a)).toEqual([x]);
    b.moveTask(a, "shipped", 1);
    expect(b.tasksIn("shipped").map((t) => t.id)).toEqual([other, a]);
    b.moveTask(a, "archived");
    const late = add(b, "Late");
    b.addBlocker(a, late);
    expect(b.getTask(a).columnId).toBe("archived");
    b.moveTask(a, "shipped");
    expect(() => b.moveTask(a, "doing")).not.toThrow();
    expect(() => b.moveTask(a, "shipped")).toThrow(BlockedTaskError);
  });

  test("the blocked check comes before the WIP limit check", () => {
    const b = board({}, [{ id: "todo" }, { id: "done", done: true, wipLimit: 1 }]);
    const a = add(b, "A");
    const x = add(b, "X");
    add(b, "Full", "medium", "done");
    b.addBlocker(a, x);
    expect(() => b.moveTask(a, "done")).toThrow(BlockedTaskError);
    b.removeBlocker(a, x);
    expect(() => b.moveTask(a, "done")).toThrow(WipLimitError);
  });
});

describe("nextActionable", () => {
  test("a blocker's low priority is not raised by an urgent dependent", () => {
    const b = board();
    const a = add(b, "A", "low");
    const urgent = add(b, "B", "urgent");
    add(b, "C", "medium");
    b.addBlocker(urgent, a);
    expect(titles(b)).toEqual(["C", "A", "B"]);
  });

  test("a task that becomes ready competes on priority straight away", () => {
    const b = board();
    const a = add(b, "A", "low");
    const urgent = add(b, "B", "urgent");
    add(b, "C", "low");
    b.addBlocker(urgent, a);
    expect(titles(b)).toEqual(["A", "B", "C"]);
  });

  test("ties break by creation number, not by id or board position", () => {
    const b = board({ idForNumber: reversedIds });
    add(b, "One", "high", "doing");
    add(b, "Two", "high");
    const three = add(b, "Three", "medium");
    add(b, "Four", "high", "doing");
    const five = add(b, "Five", "urgent");
    b.moveTask(three, "todo", 0);
    b.moveTask(five, "doing", 0);
    expect(titles(b)).toEqual(["Five", "One", "Two", "Four", "Three"]);
  });

  test("finished tasks are left out and finished blockers are ignored", () => {
    expect(board().nextActionable()).toEqual([]);
    const b = board();
    const a = add(b, "A", "low");
    const p = add(b, "B", "medium");
    const c = add(b, "C", "high");
    const d = add(b, "D", "urgent");
    const f = add(b, "F", "urgent", "shipped");
    const e = add(b, "E", "low");
    b.addBlocker(p, a);
    b.addBlocker(c, a);
    b.addBlocker(d, p);
    b.addBlocker(d, c);
    b.addBlocker(e, f);
    expect(titles(b)).toEqual(["A", "C", "B", "D", "E"]);
    b.moveTask(a, "shipped");
    b.moveTask(c, "archived");
    expect(titles(b)).toEqual(["B", "D", "E"]);
    const done = board();
    add(done, "Finished", "urgent", "shipped");
    expect(done.nextActionable()).toEqual([]);
  });
});

describe("persistence version 2", () => {
  test("saving writes version 2 with blockedBy and loading restores the links", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    const y = add(b, "Y");
    b.moveTask(a, "shipped", 0);
    b.addBlocker(a, y);
    b.addBlocker(a, x);
    b.addBlocker(y, x);
    expect(() => b.moveTask(a, "archived")).not.toThrow();
    const doc = toDocument(b);
    expect(SCHEMA_VERSION).toBe(2);
    expect(doc.schemaVersion).toBe(2);
    expect(Object.fromEntries(doc.tasks.map((t) => [t.id, t.blockedBy]))).toEqual({ [a]: [y, x], [x]: [], [y]: [x] });

    const loaded = parseBoard(serializeBoard(b));
    expect(loaded.events.size).toBe(0);
    expect(loaded.blockersOf(a)).toEqual([y, x]);
    expect(loaded.dependentsOf(x)).toEqual([a, y]);
    expect(loaded.getTask(a).columnId).toBe("archived");
    expect(() => loaded.moveTask(y, "shipped")).toThrow(BlockedTaskError);
    expect(() => loaded.addBlocker(x, a)).toThrow(DependencyCycleError);
  });

  test("version 1 documents migrate without being modified and load with no dependencies", () => {
    const v1 = {
      schemaVersion: 1,
      nextNumber: 4,
      columns: [
        { id: "todo", name: "To do", wipLimit: null, done: false },
        { id: "done", name: "Done", wipLimit: 2, done: true },
      ],
      tasks: [
        { id: "T-1", number: 1, title: "Old", description: "from v1", columnId: "todo", priority: "high", assignees: ["alice"], tags: ["legacy"], createdAt: "2023-01-01T00:00:00.000Z", updatedAt: "2023-01-02T00:00:00.000Z" },
        { id: "T-3", number: 3, title: "Older", description: "", columnId: "done", priority: "low", assignees: [], tags: [], createdAt: "2023-01-03T00:00:00.000Z", updatedAt: "2023-01-03T00:00:00.000Z" },
      ],
    };
    const pristine = JSON.parse(JSON.stringify(v1));
    const migrated = migrateDocument(v1);
    expect(v1).toEqual(pristine);
    expect(migrated).toEqual({
      ...pristine,
      schemaVersion: 2,
      tasks: pristine.tasks.map((t: object) => ({ ...t, blockedBy: [] })),
    });
    expect(migrateDocument(migrated)).toEqual(migrated);

    const loaded = parseBoard(JSON.stringify(v1));
    expect(loaded.getTask("T-1")).toMatchObject({ title: "Old", priority: "high", tags: ["legacy"] });
    expect(loaded.blockersOf("T-1")).toEqual([]);
    expect(loaded.createTask({ title: "New" }).id).toBe("T-4");
    expect(toDocument(loaded).schemaVersion).toBe(2);
    expect(fromDocument(v1).getTask("T-3").columnId).toBe("done");
  });

  test("invalid version 2 dependency data is rejected with PersistenceError", () => {
    const b = board();
    const a = add(b, "A");
    const x = add(b, "X");
    b.addBlocker(a, x);
    const good = toDocument(b);
    const variants: ((doc: { tasks: Record<string, unknown>[] }) => void)[] = [
      (doc) => delete doc.tasks[0]!.blockedBy,
      (doc) => (doc.tasks[0]!.blockedBy = x),
      (doc) => (doc.tasks[0]!.blockedBy = [7]),
      (doc) => (doc.tasks[0]!.blockedBy = ["nobody"]),
      (doc) => (doc.tasks[0]!.blockedBy = [x, x]),
      (doc) => (doc.tasks[1]!.blockedBy = [x]),
      (doc) => (doc.tasks[1]!.blockedBy = [a]),
    ];
    expect(() => fromDocument(JSON.parse(JSON.stringify(good)))).not.toThrow();
    for (const mutate of variants) {
      const doc = JSON.parse(JSON.stringify(good));
      mutate(doc);
      expect(() => fromDocument(doc)).toThrow(PersistenceError);
      expect(() => parseBoard(JSON.stringify(doc))).toThrow(PersistenceError);
    }
  });

  test("unsupported schema versions are refused everywhere", () => {
    const good = toDocument(board());
    for (const version of [3, 0, "1", "2", null]) {
      const doc = { ...good, schemaVersion: version };
      expect(() => migrateDocument(doc)).toThrow(UnsupportedSchemaVersionError);
      expect(() => fromDocument(doc)).toThrow(UnsupportedSchemaVersionError);
      expect(() => parseBoard(JSON.stringify(doc))).toThrow(UnsupportedSchemaVersionError);
    }
    const { schemaVersion: _omitted, ...missing } = good;
    expect(() => migrateDocument(missing)).toThrow(PersistenceError);
    expect(() => migrateDocument("not a document")).toThrow(PersistenceError);
    expect(() => fromDocument([])).toThrow(PersistenceError);
  });
});
