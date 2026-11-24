import { describe, expect, test } from "bun:test";
import { manualClock } from "../src/clock";
import { EventLog, type RecordedEvent } from "../src/events";
import { makeBoard } from "./helpers";

describe("EventLog", () => {
  test("numbers and timestamps entries in order", () => {
    const log = new EventLog(manualClock("2024-01-01T00:00:00.000Z", 60_000));
    log.record({ type: "column.added", columnId: "a" });
    log.record({ type: "column.removed", columnId: "a" });
    expect(log.all().map((entry) => [entry.seq, entry.at])).toEqual([
      [1, "2024-01-01T00:00:00.000Z"],
      [2, "2024-01-01T00:01:00.000Z"],
    ]);
    expect(log.since(1).map((entry) => entry.type)).toEqual(["column.removed"]);
  });

  test("subscribers hear new events until they unsubscribe", () => {
    const log = new EventLog();
    const heard: RecordedEvent[] = [];
    const stop = log.subscribe((event) => heard.push(event));
    log.record({ type: "column.added", columnId: "a" });
    stop();
    log.record({ type: "column.added", columnId: "b" });
    expect(heard).toHaveLength(1);
  });
});

describe("board events", () => {
  test("each task operation records one event", () => {
    const board = makeBoard();
    const task = board.createTask({ title: "A" });
    board.editTask(task.id, { title: "A2" });
    board.moveTask(task.id, "doing", 0);
    board.deleteTask(task.id);
    expect(board.events.forTask(task.id).map((event) => event.type)).toEqual([
      "task.created",
      "task.edited",
      "task.moved",
      "task.deleted",
    ]);
  });

  test("operations that change nothing record nothing", () => {
    const board = makeBoard();
    const task = board.createTask({ title: "A" });
    board.editTask(task.id, { title: " A " });
    board.moveTask(task.id, "todo", 0);
    expect(board.events.size).toBe(1);
  });

  test("move events carry the source, target, and position", () => {
    const board = makeBoard();
    const task = board.createTask({ title: "A" });
    board.moveTask(task.id, "done");
    expect(board.events.ofType("task.moved")[0]).toMatchObject({ from: "todo", to: "done", position: 0 });
  });
});
