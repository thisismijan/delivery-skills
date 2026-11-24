import { ValidationError } from "./errors";

/** Ordered from least to most pressing. */
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface Task {
  /** Stable identifier, unique on its board. */
  id: string;
  /** 1-based creation sequence on its board. Numbers are never reused. */
  number: number;
  title: string;
  description: string;
  columnId: string;
  priority: Priority;
  /** Lower-case handles, without a leading "@", in the order they were given. */
  assignees: string[];
  /** Lower-case tags, without a leading "#", in the order they were given. */
  tags: string[];
  /** ISO-8601 timestamps. */
  createdAt: string;
  updatedAt: string;
}

export interface NewTaskInput {
  title: string;
  description?: string;
  /** Defaults to the board's first column. */
  columnId?: string;
  priority?: Priority;
  assignees?: string[];
  tags?: string[];
}

export interface TaskPatch {
  title?: string;
  description?: string;
  priority?: Priority;
  assignees?: string[];
  tags?: string[];
}

export type EditableField = keyof TaskPatch;

export const MAX_TITLE_LENGTH = 200;
const TAG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && (PRIORITIES as readonly string[]).includes(value);
}

/** Higher rank means more pressing: low is 0, urgent is 3. */
export function priorityRank(priority: Priority): number {
  return PRIORITIES.indexOf(priority);
}

export function normalizeTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("title must not be empty");
  }
  if (trimmed.length > MAX_TITLE_LENGTH) {
    throw new ValidationError(`title must be at most ${MAX_TITLE_LENGTH} characters`);
  }
  return trimmed;
}

export function normalizeTag(tag: string): string {
  const value = tag.trim().replace(/^#/, "").toLowerCase();
  if (!TAG_PATTERN.test(value)) {
    throw new ValidationError(`invalid tag: ${JSON.stringify(tag)}`);
  }
  return value;
}

export function normalizeAssignee(handle: string): string {
  const value = handle.trim().replace(/^@/, "").toLowerCase();
  if (!HANDLE_PATTERN.test(value)) {
    throw new ValidationError(`invalid assignee: ${JSON.stringify(handle)}`);
  }
  return value;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

export function normalizeTags(tags: readonly string[]): string[] {
  return dedupe(tags.map(normalizeTag));
}

export function normalizeAssignees(handles: readonly string[]): string[] {
  return dedupe(handles.map(normalizeAssignee));
}

export function validatePriority(priority: unknown): Priority {
  if (!isPriority(priority)) {
    throw new ValidationError(`invalid priority: ${JSON.stringify(priority)}`);
  }
  return priority;
}

export function cloneTask(task: Task): Task {
  return { ...task, assignees: [...task.assignees], tags: [...task.tags] };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Applies a patch to a copy of the task. Fields whose normalized value equals
 * the current one are not reported as changed. Timestamps are left alone.
 */
export function applyPatch(task: Task, patch: TaskPatch): { task: Task; changed: EditableField[] } {
  const next = cloneTask(task);
  const changed: EditableField[] = [];

  if (patch.title !== undefined) {
    const title = normalizeTitle(patch.title);
    if (title !== next.title) {
      next.title = title;
      changed.push("title");
    }
  }
  if (patch.description !== undefined && patch.description !== next.description) {
    next.description = patch.description;
    changed.push("description");
  }
  if (patch.priority !== undefined) {
    const priority = validatePriority(patch.priority);
    if (priority !== next.priority) {
      next.priority = priority;
      changed.push("priority");
    }
  }
  if (patch.assignees !== undefined) {
    const assignees = normalizeAssignees(patch.assignees);
    if (!sameList(assignees, next.assignees)) {
      next.assignees = assignees;
      changed.push("assignees");
    }
  }
  if (patch.tags !== undefined) {
    const tags = normalizeTags(patch.tags);
    if (!sameList(tags, next.tags)) {
      next.tags = tags;
      changed.push("tags");
    }
  }
  return { task: next, changed };
}
