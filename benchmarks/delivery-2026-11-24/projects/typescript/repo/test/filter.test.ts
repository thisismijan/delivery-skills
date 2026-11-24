import { describe, expect, test } from "bun:test";
import { filterTasks, groupByAssignee, sortTasks } from "../src/filter";
import { ids, makeBoard } from "./helpers";

function sampleBoard() {
  const board = makeBoard();
  board.createTask({ title: "Fix login", assignees: ["alice"], tags: ["bug"], priority: "high" });
  board.createTask({ title: "Write docs", description: "Login page too", assignees: ["bob"], priority: "low" });
  board.createTask({ title: "Triage", columnId: "doing", assignees: ["alice", "bob"], tags: ["bug"], priority: "urgent" });
  board.createTask({ title: "Plan sprint" });
  return board;
}

describe("filterTasks", () => {
  test("combines criteria with AND", () => {
    const tasks = sampleBoard().allTasks();
    expect(ids(filterTasks(tasks, { assignee: "Alice", tag: "bug" }))).toEqual(["T-1", "T-3"]);
    expect(ids(filterTasks(tasks, { assignee: "alice", columnId: "todo" }))).toEqual(["T-1"]);
  });

  test("text matches title or description, ignoring case", () => {
    const tasks = sampleBoard().allTasks();
    expect(ids(filterTasks(tasks, { text: "LOGIN" }))).toEqual(["T-1", "T-2"]);
  });

  test("filters unassigned tasks and lists of priorities", () => {
    const tasks = sampleBoard().allTasks();
    expect(ids(filterTasks(tasks, { unassigned: true }))).toEqual(["T-4"]);
    expect(ids(filterTasks(tasks, { priority: ["high", "urgent"] }))).toEqual(["T-1", "T-3"]);
  });
});

describe("sorting and grouping", () => {
  test("priority sort puts the most pressing first, ties by creation", () => {
    const tasks = sampleBoard().allTasks();
    expect(ids(sortTasks(tasks, "priority"))).toEqual(["T-3", "T-1", "T-4", "T-2"]);
  });

  test("groupByAssignee lists a shared task under each assignee", () => {
    const groups = groupByAssignee(sampleBoard().allTasks());
    expect(ids(groups.get("alice") ?? [])).toEqual(["T-1", "T-3"]);
    expect(ids(groups.get("bob") ?? [])).toEqual(["T-2", "T-3"]);
  });
});
