import { describe, expect, test } from "bun:test";
import { PersistenceError, UnsupportedSchemaVersionError } from "../src/errors";
import { fromDocument, parseBoard, serializeBoard, toDocument } from "../src/persistence";
import { makeBoard } from "./helpers";

function populated() {
  const board = makeBoard([{ id: "todo" }, { id: "doing", wipLimit: 2 }, { id: "done", done: true }]);
  const a = board.createTask({ title: "A", tags: ["x"] });
  board.createTask({ title: "B", assignees: ["carol"] });
  board.createTask({ title: "C" });
  board.moveTask(a.id, "doing");
  board.deleteTask("T-3");
  return board;
}

describe("persistence", () => {
  test("a board survives a JSON round trip", () => {
    const board = populated();
    const restored = parseBoard(serializeBoard(board));
    expect(restored.columns).toEqual(board.columns);
    expect(restored.allTasks()).toEqual(board.allTasks());
  });

  test("documents carry the schema version", () => {
    expect(toDocument(populated()).schemaVersion).toBe(1);
  });

  test("task numbers keep counting after a reload", () => {
    const restored = parseBoard(serializeBoard(populated()));
    expect(restored.createTask({ title: "D" }).id).toBe("T-4");
  });

  test("an unknown schema version is refused", () => {
    const doc = { ...toDocument(populated()), schemaVersion: 7 };
    expect(() => fromDocument(doc)).toThrow(UnsupportedSchemaVersionError);
  });

  test("malformed input raises PersistenceError", () => {
    expect(() => parseBoard("{not json")).toThrow(PersistenceError);
    expect(() => fromDocument({ schemaVersion: 1, columns: [], tasks: "nope", nextNumber: 1 })).toThrow(PersistenceError);
    const doc = toDocument(populated());
    doc.tasks[0]!.columnId = "missing";
    expect(() => fromDocument(doc)).toThrow(PersistenceError);
  });
});
