import { describe, expect, test } from "bun:test";
import { ValidationError } from "../src/errors";
import { applyPatch, normalizeAssignee, normalizeTag, normalizeTitle, priorityRank, type Task } from "../src/task";

const base: Task = {
  id: "T-1",
  number: 1,
  title: "Write release notes",
  description: "",
  columnId: "todo",
  priority: "medium",
  assignees: ["alice"],
  tags: ["docs"],
  createdAt: "2024-03-01T09:00:00.000Z",
  updatedAt: "2024-03-01T09:00:00.000Z",
};

describe("normalization", () => {
  test("titles are trimmed and must not be blank", () => {
    expect(normalizeTitle("  Ship it  ")).toBe("Ship it");
    expect(() => normalizeTitle("   ")).toThrow(ValidationError);
  });

  test("tags lose a leading # and are lower-cased", () => {
    expect(normalizeTag("#Urgent")).toBe("urgent");
    expect(() => normalizeTag("two words")).toThrow(ValidationError);
  });

  test("assignees lose a leading @ and are lower-cased", () => {
    expect(normalizeAssignee(" @Alice ")).toBe("alice");
    expect(() => normalizeAssignee("")).toThrow(ValidationError);
  });

  test("priorities rank from low to urgent", () => {
    expect(priorityRank("low")).toBeLessThan(priorityRank("medium"));
    expect(priorityRank("high")).toBeLessThan(priorityRank("urgent"));
  });
});

describe("applyPatch", () => {
  test("reports only the fields that actually changed", () => {
    const { task, changed } = applyPatch(base, { title: "Write release notes", tags: ["Docs", "release"] });
    expect(changed).toEqual(["tags"]);
    expect(task.tags).toEqual(["docs", "release"]);
  });

  test("does not modify the original task", () => {
    applyPatch(base, { assignees: ["bob"] });
    expect(base.assignees).toEqual(["alice"]);
  });
});
