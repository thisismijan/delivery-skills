import { priorityRank, type Priority, type Task } from "./task";

/** Every criterion given must hold. Omitted criteria match everything. */
export interface TaskCriteria {
  columnId?: string;
  assignee?: string;
  tag?: string;
  priority?: Priority | Priority[];
  /** Case-insensitive substring of the title or description. */
  text?: string;
  /** True for tasks with no assignee, false for tasks with at least one. */
  unassigned?: boolean;
}

export type SortKey = "priority" | "created" | "updated" | "title";

export function matchesCriteria(task: Task, criteria: TaskCriteria): boolean {
  if (criteria.columnId !== undefined && task.columnId !== criteria.columnId) {
    return false;
  }
  if (criteria.assignee !== undefined && !task.assignees.includes(criteria.assignee.toLowerCase())) {
    return false;
  }
  if (criteria.tag !== undefined && !task.tags.includes(criteria.tag.toLowerCase())) {
    return false;
  }
  if (criteria.priority !== undefined) {
    const wanted = Array.isArray(criteria.priority) ? criteria.priority : [criteria.priority];
    if (!wanted.includes(task.priority)) {
      return false;
    }
  }
  if (criteria.text !== undefined) {
    const needle = criteria.text.toLowerCase();
    const haystack = `${task.title}\n${task.description}`.toLowerCase();
    if (!haystack.includes(needle)) {
      return false;
    }
  }
  if (criteria.unassigned !== undefined && (task.assignees.length === 0) !== criteria.unassigned) {
    return false;
  }
  return true;
}

/** Keeps the input order. */
export function filterTasks(tasks: readonly Task[], criteria: TaskCriteria): Task[] {
  return tasks.filter((task) => matchesCriteria(task, criteria));
}

const comparators: Record<SortKey, (a: Task, b: Task) => number> = {
  priority: (a, b) => priorityRank(b.priority) - priorityRank(a.priority),
  created: (a, b) => a.number - b.number,
  updated: (a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0),
  title: (a, b) => a.title.localeCompare(b.title),
};

/**
 * Returns a sorted copy. Priority sorts most pressing first, updated sorts most
 * recent first. Ties fall back to creation order.
 */
export function sortTasks(tasks: readonly Task[], key: SortKey): Task[] {
  const compare = comparators[key];
  return [...tasks].sort((a, b) => compare(a, b) || a.number - b.number);
}

/** Groups tasks by assignee handle. A task with several assignees appears under each. */
export function groupByAssignee(tasks: readonly Task[]): Map<string, Task[]> {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    for (const assignee of task.assignees) {
      const group = groups.get(assignee) ?? [];
      group.push(task);
      groups.set(assignee, group);
    }
  }
  return groups;
}
