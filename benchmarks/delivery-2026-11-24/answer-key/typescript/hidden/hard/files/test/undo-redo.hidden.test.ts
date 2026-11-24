import { describe, expect, test } from "bun:test";
import { Board, type BoardOptions, type ColumnInput } from "../src/board";
import { manualClock } from "../src/clock";
import { ValidationError, WipLimitError } from "../src/errors";
import { parseBoard, serializeBoard } from "../src/persistence";

function board(columns?: ColumnInput[], options: BoardOptions = {}): Board {
  return new Board(columns, { clock: manualClock("2024-06-01T10:00:00.000Z", 1000), ...options });
}

function layout(b: Board): Record<string, string[]> {
  return Object.fromEntries(b.columns.map((column) => [column.id, b.tasksIn(column.id).map((task) => task.id)]));
}

describe("undo and redo", () => {
  test("nothing to undo or redo on a fresh board", () => {
    const b = board();
    expect(b.canUndo()).toBe(false);
    expect(b.canRedo()).toBe(false);
    expect(b.undo()).toBe(false);
    expect(b.redo()).toBe(false);
    expect(b.events.size).toBe(0);
  });

  test("undoing a create removes the task and redo restores it exactly", () => {
    const b = board();
    b.createTask({ title: "A" });
    const created = b.createTask({ title: "B", tags: ["x"], assignees: ["alice"], priority: "high" });
    expect(b.undo()).toBe(true);
    expect(b.hasTask(created.id)).toBe(false);
    expect(b.canRedo()).toBe(true);
    expect(b.redo()).toBe(true);
    expect(b.getTask(created.id)).toEqual(created);
    expect(layout(b)).toEqual({ todo: ["T-1", "T-2"], doing: [], done: [] });
  });

  test("an undone create does not give its number back", () => {
    const b = board();
    const first = b.createTask({ title: "A" });
    b.undo();
    const second = b.createTask({ title: "B" });
    expect(first.id).toBe("T-1");
    expect(second.id).toBe("T-2");
    expect(second.number).toBe(2);
    expect(b.canRedo()).toBe(false);
  });

  test("undoing an edit restores the old values and updatedAt; redo reapplies them", () => {
    const b = board();
    const original = b.createTask({ title: "Draft", tags: ["a"], priority: "low" });
    const edited = b.editTask(original.id, { title: "Final", tags: ["a", "b"], priority: "urgent" });
    expect(b.undo()).toBe(true);
    expect(b.getTask(original.id)).toEqual(original);
    expect(b.redo()).toBe(true);
    expect(b.getTask(original.id)).toEqual(edited);
  });

  test("undoing a move between columns restores the column and both orders", () => {
    const b = board();
    const a = b.createTask({ title: "A" });
    const m = b.createTask({ title: "M" });
    const c = b.createTask({ title: "C" });
    const d = b.createTask({ title: "D", columnId: "doing" });
    const e = b.createTask({ title: "E", columnId: "doing" });
    const before = b.getTask(m.id);
    b.moveTask(m.id, "doing", 1);
    const after = b.getTask(m.id);
    expect(layout(b)).toEqual({ todo: [a.id, c.id], doing: [d.id, m.id, e.id], done: [] });
    b.undo();
    expect(layout(b)).toEqual({ todo: [a.id, m.id, c.id], doing: [d.id, e.id], done: [] });
    expect(b.getTask(m.id)).toEqual(before);
    b.redo();
    expect(layout(b)).toEqual({ todo: [a.id, c.id], doing: [d.id, m.id, e.id], done: [] });
    expect(b.getTask(m.id)).toEqual(after);
  });

  test("undoing a reorder within a column restores the order", () => {
    const b = board();
    const a = b.createTask({ title: "A" });
    const m = b.createTask({ title: "B" });
    const c = b.createTask({ title: "C" });
    b.moveTask(a.id, "todo", 2);
    expect(layout(b).todo).toEqual([m.id, c.id, a.id]);
    b.undo();
    expect(layout(b).todo).toEqual([a.id, m.id, c.id]);
  });

  test("undoing a delete brings the task back to its column and position", () => {
    const b = board();
    b.createTask({ title: "Other" });
    const a = b.createTask({ title: "A", columnId: "doing" });
    const m = b.createTask({ title: "Middle", columnId: "doing", tags: ["keep"], assignees: ["bob"] });
    const c = b.createTask({ title: "C", columnId: "doing" });
    b.editTask(m.id, { description: "details" });
    const snapshot = b.getTask(m.id);
    b.deleteTask(m.id);
    expect(b.undo()).toBe(true);
    expect(layout(b).doing).toEqual([a.id, m.id, c.id]);
    expect(b.getTask(m.id)).toEqual(snapshot);
    expect(b.redo()).toBe(true);
    expect(b.hasTask(m.id)).toBe(false);
    expect(layout(b).doing).toEqual([a.id, c.id]);
  });

  test("undoing everything and redoing everything walks the exact states", () => {
    const b = board();
    const states: string[] = [JSON.stringify(b.allTasks())];
    const a = b.createTask({ title: "A" });
    states.push(JSON.stringify(b.allTasks()));
    b.editTask(a.id, { title: "A2" });
    states.push(JSON.stringify(b.allTasks()));
    b.moveTask(a.id, "done");
    states.push(JSON.stringify(b.allTasks()));
    b.deleteTask(a.id);
    states.push(JSON.stringify(b.allTasks()));
    for (let i = states.length - 2; i >= 0; i -= 1) {
      expect(b.undo()).toBe(true);
      expect(JSON.stringify(b.allTasks())).toBe(states[i]!);
    }
    expect(b.undo()).toBe(false);
    for (let i = 1; i < states.length; i += 1) {
      expect(b.redo()).toBe(true);
      expect(JSON.stringify(b.allTasks())).toBe(states[i]!);
    }
    expect(b.redo()).toBe(false);
  });

  test("a new operation clears redo", () => {
    const b = board();
    const a = b.createTask({ title: "A" });
    b.editTask(a.id, { title: "A2" });
    b.undo();
    expect(b.canRedo()).toBe(true);
    b.moveTask(a.id, "doing");
    expect(b.canRedo()).toBe(false);
    expect(b.redo()).toBe(false);
    expect(b.getTask(a.id).title).toBe("A");
  });

  test("failed and no-op operations are not recorded and keep redo", () => {
    const b = board([{ id: "todo" }, { id: "doing", wipLimit: 1 }]);
    const a = b.createTask({ title: "A" });
    const x = b.createTask({ title: "X", columnId: "doing" });
    b.editTask(a.id, { title: "A2" });
    b.undo();
    b.editTask(a.id, { title: "A" });
    b.moveTask(a.id, "todo", 0);
    expect(() => b.moveTask(a.id, "doing")).toThrow(WipLimitError);
    expect(() => b.editTask(a.id, { title: "  " })).toThrow(ValidationError);
    expect(b.canRedo()).toBe(true);
    expect(b.redo()).toBe(true);
    expect(b.getTask(a.id).title).toBe("A2");
    b.undo();
    b.undo();
    expect(b.hasTask(x.id)).toBe(false);
    expect(b.undo()).toBe(true);
    expect(b.size).toBe(0);
  });

  test("the history limit drops the oldest operations first", () => {
    const b = board(undefined, { historyLimit: 2 });
    b.createTask({ title: "A" });
    b.createTask({ title: "B" });
    b.createTask({ title: "C" });
    expect(b.undo()).toBe(true);
    expect(b.undo()).toBe(true);
    expect(b.canUndo()).toBe(false);
    expect(b.undo()).toBe(false);
    expect(b.allTasks().map((task) => task.title)).toEqual(["A"]);
    expect(b.redo()).toBe(true);
    expect(b.redo()).toBe(true);
    expect(b.allTasks().map((task) => task.title)).toEqual(["A", "B", "C"]);
  });

  test("the default limit is 100, 0 disables history, and invalid limits are rejected", () => {
    const b = board();
    for (let i = 0; i < 101; i += 1) b.createTask({ title: `T${i}` });
    let undone = 0;
    while (b.undo()) undone += 1;
    expect(undone).toBe(100);
    expect(b.allTasks().map((task) => task.title)).toEqual(["T0"]);

    const off = board(undefined, { historyLimit: 0 });
    off.createTask({ title: "A" });
    expect(off.canUndo()).toBe(false);
    expect(off.undo()).toBe(false);
    expect(off.size).toBe(1);

    expect(() => board(undefined, { historyLimit: -1 })).toThrow(ValidationError);
    expect(() => board(undefined, { historyLimit: 1.5 })).toThrow(ValidationError);
  });

  test("column changes clear both undo and redo", () => {
    const changes: ((b: Board) => void)[] = [
      (b) => b.addColumn({ id: "review" }),
      (b) => b.renameColumn("doing", "Working"),
      (b) => b.setWipLimit("doing", 3),
      (b) => b.removeColumn("done"),
    ];
    for (const change of changes) {
      const b = board();
      const a = b.createTask({ title: "A" });
      b.editTask(a.id, { title: "A2" });
      b.undo();
      expect(b.canUndo() && b.canRedo()).toBe(true);
      change(b);
      expect(b.canUndo()).toBe(false);
      expect(b.canRedo()).toBe(false);
    }
  });

  test("undo and redo ignore WIP limits", () => {
    const b = board([{ id: "todo" }, { id: "doing" }]);
    const a = b.createTask({ title: "A", columnId: "doing" });
    const c = b.createTask({ title: "C", columnId: "doing" });
    b.setWipLimit("doing", 1);
    b.moveTask(a.id, "todo");
    expect(b.undo()).toBe(true);
    expect(layout(b)).toEqual({ todo: [], doing: [a.id, c.id] });
    b.deleteTask(a.id);
    expect(b.undo()).toBe(true);
    expect(layout(b)).toEqual({ todo: [], doing: [a.id, c.id] });
    expect(b.redo()).toBe(true);
    expect(layout(b)).toEqual({ todo: [], doing: [c.id] });
    expect(b.getColumn("doing").wipLimit).toBe(1);
  });

  test("undo and redo record one history event each and no task events", () => {
    const b = board();
    const a = b.createTask({ title: "A" });
    b.moveTask(a.id, "doing");
    const mark = b.events.last()?.seq ?? 0;
    b.undo();
    b.undo();
    b.redo();
    b.redo();
    b.redo();
    expect(b.events.since(mark).map((e) => (e.type === "history.undone" || e.type === "history.redone" ? [e.type, e.operation, e.taskId] : [e.type]))).toEqual([
      ["history.undone", "move", a.id],
      ["history.undone", "create", a.id],
      ["history.redone", "create", a.id],
      ["history.redone", "move", a.id],
    ]);
  });

  test("a loaded board starts with an empty history", () => {
    const b = board();
    const a = b.createTask({ title: "A" });
    b.editTask(a.id, { title: "A2" });
    b.undo();
    const loaded = parseBoard(serializeBoard(b), { clock: manualClock("2024-06-02T00:00:00.000Z") });
    expect(loaded.canUndo()).toBe(false);
    expect(loaded.canRedo()).toBe(false);
    const rebuilt = Board.fromSnapshot(b.snapshot());
    expect(rebuilt.canUndo()).toBe(false);
  });
});
