import { describe, expect, test } from "bun:test";
import { Board, type ColumnCount } from "../src/board";
import { manualClock } from "../src/clock";

function board(columns?: ConstructorParameters<typeof Board>[0]): Board {
  return new Board(columns, { clock: manualClock("2024-05-01T08:00:00.000Z", 1000) });
}

describe("Board.columnCounts", () => {
  test("lists every column in order, including empty ones", () => {
    const b = board([{ id: "backlog", name: "Backlog" }, { id: "todo" }, { id: "doing" }, { id: "done", done: true }]);
    b.createTask({ title: "A", columnId: "doing" });
    b.createTask({ title: "B", columnId: "doing" });
    b.createTask({ title: "C", columnId: "done" });
    const counts: ColumnCount[] = b.columnCounts();
    expect(counts.map((c) => [c.columnId, c.name, c.count])).toEqual([
      ["backlog", "Backlog", 0],
      ["todo", "todo", 0],
      ["doing", "doing", 2],
      ["done", "done", 1],
    ]);
  });

  test("a board with no tasks reports zero for every column", () => {
    const counts = board().columnCounts();
    expect(counts.map((c) => c.columnId)).toEqual(["todo", "doing", "done"]);
    expect(counts.every((c) => c.count === 0 && c.atLimit === false && c.wipLimit === null)).toBe(true);
  });

  test("atLimit is true at or over a limit and false without one", () => {
    const b = board([{ id: "todo" }, { id: "doing", wipLimit: 2 }, { id: "review", wipLimit: 3 }]);
    b.createTask({ title: "A", columnId: "doing" });
    b.createTask({ title: "B", columnId: "doing" });
    b.createTask({ title: "C", columnId: "review" });
    for (let i = 0; i < 5; i += 1) b.createTask({ title: `T${i}` });
    expect(b.columnCounts().map((c) => [c.columnId, c.wipLimit, c.atLimit])).toEqual([
      ["todo", null, false],
      ["doing", 2, true],
      ["review", 3, false],
    ]);
    b.setWipLimit("doing", 1);
    const doing = b.columnCounts().find((c) => c.columnId === "doing");
    expect(doing).toEqual({ columnId: "doing", name: "doing", count: 2, wipLimit: 1, atLimit: true });
  });

  test("reflects moves, deletes, new columns, and renames", () => {
    const b = board();
    const a = b.createTask({ title: "A" });
    const c = b.createTask({ title: "C" });
    b.moveTask(a.id, "doing");
    b.deleteTask(c.id);
    b.addColumn({ id: "review", name: "Review" }, 2);
    b.renameColumn("doing", "Working");
    expect(b.columnCounts().map((x) => [x.columnId, x.name, x.count])).toEqual([
      ["todo", "To do", 0],
      ["doing", "Working", 1],
      ["review", "Review", 0],
      ["done", "Done", 0],
    ]);
  });

  test("records no events and does not change the board", () => {
    const b = board();
    b.createTask({ title: "A" });
    const before = b.events.size;
    const tasksBefore = b.allTasks();
    b.columnCounts();
    b.columnCounts();
    expect(b.events.size).toBe(before);
    expect(b.allTasks()).toEqual(tasksBefore);
  });
});
