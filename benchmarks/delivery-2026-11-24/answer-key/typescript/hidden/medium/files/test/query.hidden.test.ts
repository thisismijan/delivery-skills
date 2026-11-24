import { describe, expect, test } from "bun:test";
import { Board } from "../src/board";
import { manualClock } from "../src/clock";
import { TaskboardError } from "../src/errors";
import { matchesQuery, parseQuery, QuerySyntaxError, searchTasks } from "../src/query";
import type { Task } from "../src/task";

function sample(): Task[] {
  const board = new Board(undefined, { clock: manualClock("2024-05-01T08:00:00.000Z", 1000) });
  board.createTask({ title: "Fix the Login Page", assignees: ["alice"], tags: ["bug", "urgent"], priority: "high" });
  board.createTask({ title: "Page login copy", description: "Follow-up from review", assignees: ["bob"], tags: ["ux"], priority: "low" });
  board.createTask({ title: "Ratio 3:1 layout", description: "Ship it due:friday", assignees: ["alice", "bob"], tags: ["ux", "blocked"], columnId: "doing" });
  board.createTask({ title: "Release notes", description: "status:done is not a field here", tags: ["docs"], columnId: "done", priority: "urgent" });
  board.createTask({ title: "Cleanup", assignees: ["alicia"], tags: ["bug", "blocked"], columnId: "done" });
  return board.allTasks();
}

function titles(tasks: Task[]): string[] {
  return tasks.map((task) => task.title);
}

function search(query: string): string[] {
  return titles(searchTasks(sample(), query));
}

describe("parseQuery", () => {
  test("parses the example query into ordered terms", () => {
    expect(parseQuery('status:done assignee:alice tag:urgent -tag:blocked "exact phrase"')).toEqual({
      terms: [
        { kind: "field", key: "status", value: "done", negated: false },
        { kind: "field", key: "assignee", value: "alice", negated: false },
        { kind: "field", key: "tag", value: "urgent", negated: false },
        { kind: "field", key: "tag", value: "blocked", negated: true },
        { kind: "text", value: "exact phrase", negated: false },
      ],
    });
  });

  test("lower-cases keys and values, strips @ and #, keeps text as typed", () => {
    expect(parseQuery('  STATUS:Done\tAssignee:@Alice\n TAG:#Urgent tag:"UX"  Login -"Big Thing" follow-up').terms).toEqual([
      { kind: "field", key: "status", value: "done", negated: false },
      { kind: "field", key: "assignee", value: "alice", negated: false },
      { kind: "field", key: "tag", value: "urgent", negated: false },
      { kind: "field", key: "tag", value: "ux", negated: false },
      { kind: "text", value: "Login", negated: false },
      { kind: "text", value: "Big Thing", negated: true },
      { kind: "text", value: "follow-up", negated: false },
    ]);
  });

  test("unknown keys and quoted field-like words are text terms", () => {
    expect(parseQuery('due:friday 3:1 "status:done"').terms).toEqual([
      { kind: "text", value: "due:friday", negated: false },
      { kind: "text", value: "3:1", negated: false },
      { kind: "text", value: "status:done", negated: false },
    ]);
  });

  test("each syntax error case throws QuerySyntaxError", () => {
    const bad = ['"never closed', 'ok "open', '"abc"def', '""', "tag:", 'tag:""', "assignee:@", "tag:#", "-", "a - b", "priority:critical"];
    for (const query of bad) {
      expect(() => parseQuery(query)).toThrow(QuerySyntaxError);
    }
    try {
      parseQuery("tag:");
      throw new Error("expected a QuerySyntaxError");
    } catch (error) {
      expect(error).toBeInstanceOf(TaskboardError);
    }
  });
});

describe("searchTasks", () => {
  test("an empty or whitespace-only query matches every task", () => {
    expect(parseQuery("   \t ").terms).toEqual([]);
    expect(search("")).toHaveLength(5);
    expect(search("  \n ")).toHaveLength(5);
  });

  test("text terms ignore case, must all match, and check title and description separately", () => {
    expect(search("LOGIN")).toEqual(["Fix the Login Page", "Page login copy"]);
    expect(search("login page")).toEqual(["Fix the Login Page", "Page login copy"]);
    expect(search('"login page"')).toEqual(["Fix the Login Page"]);
    expect(search('"copy follow-up"')).toEqual([]);
    expect(search("follow-up")).toEqual(["Page login copy"]);
  });

  test("field values compare whole values, ignoring case", () => {
    expect(search("assignee:ALICE")).toEqual(["Fix the Login Page", "Ratio 3:1 layout"]);
    expect(search("assignee:ali")).toEqual([]);
    expect(search("Status:DONE")).toEqual(["Release notes", "Cleanup"]);
    expect(search("priority:urgent")).toEqual(["Release notes"]);
    expect(search("tag:#BUG assignee:@alicia")).toEqual(["Cleanup"]);
  });

  test("same-key field terms are alternatives, different keys must all hold", () => {
    expect(search("tag:docs tag:ux")).toEqual(["Page login copy", "Ratio 3:1 layout", "Release notes"]);
    expect(search("assignee:alice tag:bug tag:ux")).toEqual(["Fix the Login Page", "Ratio 3:1 layout"]);
    expect(search("status:todo status:done priority:high priority:urgent")).toEqual(["Fix the Login Page", "Release notes"]);
  });

  test("negated terms exclude matches and are never alternatives", () => {
    expect(search("-tag:blocked")).toEqual(["Fix the Login Page", "Page login copy", "Release notes"]);
    expect(search("-tag:blocked -tag:bug")).toEqual(["Page login copy", "Release notes"]);
    expect(search('tag:ux -"follow-up"')).toEqual(["Ratio 3:1 layout"]);
    expect(search("tag:bug -tag:bug")).toEqual([]);
    expect(search("-login -STATUS:done")).toEqual(["Ratio 3:1 layout"]);
  });

  test("unknown keys and quoted field-like words match as text", () => {
    expect(search("due:friday")).toEqual(["Ratio 3:1 layout"]);
    expect(search("3:1")).toEqual(["Ratio 3:1 layout"]);
    expect(search('"status:done"')).toEqual(["Release notes"]);
    expect(search("status:done")).toEqual(["Release notes", "Cleanup"]);
  });

  test("returns matches in the order the tasks were given and throws on a bad query", () => {
    const tasks = sample().reverse();
    expect(titles(searchTasks(tasks, "tag:ux"))).toEqual(["Ratio 3:1 layout", "Page login copy"]);
    expect(() => searchTasks(tasks, 'tag:ux "oops')).toThrow(QuerySyntaxError);
  });

  test("matchesQuery agrees with searchTasks for a parsed query", () => {
    const tasks = sample();
    const query = parseQuery("assignee:bob -tag:blocked");
    expect(titles(tasks.filter((task) => matchesQuery(task, query)))).toEqual(["Page login copy"]);
    expect(matchesQuery(tasks[0]!, parseQuery(""))).toBe(true);
  });
});
