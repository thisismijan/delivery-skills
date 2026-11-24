import { describe, expect, test } from "bun:test";
import { Board } from "../src/board";
import { ColumnNotEmptyError, DuplicateIdError, NotFoundError, ValidationError, WipLimitError } from "../src/errors";
import { ids, makeBoard } from "./helpers";

describe("columns", () => {
  test("a new board has the default columns in order", () => {
    const board = new Board();
    expect(board.columns.map((column) => column.id)).toEqual(["todo", "doing", "done"]);
    expect(board.getColumn("done").done).toBe(true);
  });

  test("column ids must be unique", () => {
    expect(() => makeBoard([{ id: "a" }, { id: "a" }])).toThrow(DuplicateIdError);
  });

  test("addColumn inserts at the given position", () => {
    const board = makeBoard();
    board.addColumn({ id: "review", name: "Review" }, 2);
    expect(board.columns.map((column) => column.id)).toEqual(["todo", "doing", "review", "done"]);
  });

  test("a column that still holds tasks cannot be removed", () => {
    const board = makeBoard();
    board.createTask({ title: "Draft" });
    expect(() => board.removeColumn("todo")).toThrow(ColumnNotEmptyError);
    board.removeColumn("doing");
    expect(board.hasColumn("doing")).toBe(false);
  });
});

describe("tasks", () => {
  test("createTask fills defaults and numbers tasks from 1", () => {
    const board = makeBoard();
    const first = board.createTask({ title: "First" });
    const second = board.createTask({ title: "Second", columnId: "doing", priority: "high" });
    expect(first).toMatchObject({ id: "T-1", number: 1, columnId: "todo", priority: "medium", assignees: [] });
    expect(second).toMatchObject({ id: "T-2", number: 2, columnId: "doing", priority: "high" });
  });

  test("returned tasks are copies", () => {
    const board = makeBoard();
    const task = board.createTask({ title: "Copy me", tags: ["a"] });
    task.tags.push("b");
    expect(board.getTask(task.id).tags).toEqual(["a"]);
  });

  test("unknown tasks and columns raise NotFoundError", () => {
    const board = makeBoard();
    expect(() => board.getTask("T-9")).toThrow(NotFoundError);
    expect(() => board.createTask({ title: "x", columnId: "nowhere" })).toThrow(NotFoundError);
  });

  test("editTask bumps updatedAt only when something changes", () => {
    const board = makeBoard();
    const task = board.createTask({ title: "Edit me" });
    const unchanged = board.editTask(task.id, { title: "Edit me" });
    expect(unchanged.updatedAt).toBe(task.updatedAt);
    const changed = board.editTask(task.id, { priority: "urgent" });
    expect(changed.updatedAt > task.updatedAt).toBe(true);
  });

  test("deleteTask removes the task from its column", () => {
    const board = makeBoard();
    const a = board.createTask({ title: "A" });
    const b = board.createTask({ title: "B" });
    board.deleteTask(a.id);
    expect(ids(board.tasksIn("todo"))).toEqual([b.id]);
    expect(board.hasTask(a.id)).toBe(false);
  });
});

describe("moveTask", () => {
  test("moves to the bottom of another column by default", () => {
    const board = makeBoard();
    const a = board.createTask({ title: "A" });
    const b = board.createTask({ title: "B", columnId: "doing" });
    board.moveTask(a.id, "doing");
    expect(ids(board.tasksIn("doing"))).toEqual([b.id, a.id]);
    expect(board.getTask(a.id).columnId).toBe("doing");
  });

  test("reorders within a column", () => {
    const board = makeBoard();
    const a = board.createTask({ title: "A" });
    const b = board.createTask({ title: "B" });
    const c = board.createTask({ title: "C" });
    board.moveTask(c.id, "todo", 0);
    expect(ids(board.tasksIn("todo"))).toEqual([c.id, a.id, b.id]);
    expect(board.positionOf(a.id)).toBe(1);
  });

  test("rejects positions outside the target column", () => {
    const board = makeBoard();
    const a = board.createTask({ title: "A" });
    expect(() => board.moveTask(a.id, "doing", 1)).toThrow(ValidationError);
    expect(() => board.moveTask(a.id, "todo", -1)).toThrow(ValidationError);
  });

  test("respects WIP limits when entering a column", () => {
    const board = makeBoard([{ id: "todo" }, { id: "doing", wipLimit: 1 }]);
    const a = board.createTask({ title: "A" });
    const b = board.createTask({ title: "B" });
    board.moveTask(a.id, "doing");
    expect(() => board.moveTask(b.id, "doing")).toThrow(WipLimitError);
    expect(() => board.createTask({ title: "C", columnId: "doing" })).toThrow(WipLimitError);
  });
});
