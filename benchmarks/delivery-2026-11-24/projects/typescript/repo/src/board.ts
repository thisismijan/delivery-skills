import { systemClock, type Clock } from "./clock";
import {
  ColumnNotEmptyError,
  DuplicateIdError,
  NotFoundError,
  ValidationError,
  WipLimitError,
} from "./errors";
import { EventLog } from "./events";
import {
  applyPatch,
  cloneTask,
  normalizeAssignees,
  normalizeTags,
  normalizeTitle,
  validatePriority,
  type NewTaskInput,
  type Task,
  type TaskPatch,
} from "./task";

export interface Column {
  id: string;
  name: string;
  /** Maximum number of tasks the column accepts, or null for no limit. */
  wipLimit: number | null;
  /** Tasks in a done column count as finished. */
  done: boolean;
}

export interface ColumnInput {
  id: string;
  /** Defaults to the id. */
  name?: string;
  wipLimit?: number | null;
  done?: boolean;
}

export interface BoardOptions {
  clock?: Clock;
  /** Turns a task's creation number into its id. Defaults to `T-<number>`. */
  idForNumber?: (taskNumber: number) => string;
}

/** Everything needed to rebuild a board. Tasks are listed column by column, top to bottom. */
export interface BoardSnapshot {
  columns: Column[];
  tasks: Task[];
  nextNumber: number;
}

export const DEFAULT_COLUMNS: readonly ColumnInput[] = [
  { id: "todo", name: "To do" },
  { id: "doing", name: "In progress" },
  { id: "done", name: "Done", done: true },
];

const COLUMN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

function defaultIdForNumber(taskNumber: number): string {
  return `T-${taskNumber}`;
}

function validateWipLimit(limit: number | null | undefined): number | null {
  if (limit === undefined || limit === null) {
    return null;
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new ValidationError(`WIP limit must be a positive integer, got ${limit}`);
  }
  return limit;
}

function makeColumn(input: ColumnInput): Column {
  if (!COLUMN_ID_PATTERN.test(input.id)) {
    throw new ValidationError(`invalid column id: ${JSON.stringify(input.id)}`);
  }
  const name = (input.name ?? input.id).trim();
  if (name.length === 0) {
    throw new ValidationError("column name must not be empty");
  }
  return { id: input.id, name, wipLimit: validateWipLimit(input.wipLimit), done: input.done ?? false };
}

export class Board {
  readonly events: EventLog;
  private readonly clock: Clock;
  private readonly idForNumber: (taskNumber: number) => string;
  private readonly columnList: Column[] = [];
  private readonly order = new Map<string, string[]>();
  private readonly tasks = new Map<string, Task>();
  private nextNumber = 1;

  constructor(columns: readonly ColumnInput[] = DEFAULT_COLUMNS, options: BoardOptions = {}) {
    if (columns.length === 0) {
      throw new ValidationError("a board needs at least one column");
    }
    this.clock = options.clock ?? systemClock;
    this.idForNumber = options.idForNumber ?? defaultIdForNumber;
    this.events = new EventLog(this.clock);
    for (const input of columns) {
      this.insertColumn(makeColumn(input), this.columnList.length);
    }
  }

  /** Rebuilds a board from a snapshot without recording any events. */
  static fromSnapshot(snapshot: BoardSnapshot, options: BoardOptions = {}): Board {
    const board = new Board(snapshot.columns, options);
    for (const task of snapshot.tasks) {
      if (board.tasks.has(task.id)) {
        throw new DuplicateIdError("task", task.id);
      }
      const column = board.requireColumn(task.columnId);
      board.tasks.set(task.id, cloneTask(task));
      board.columnOrder(column.id).push(task.id);
    }
    const highest = Math.max(0, ...snapshot.tasks.map((task) => task.number));
    board.nextNumber = Math.max(snapshot.nextNumber, highest + 1);
    return board;
  }

  snapshot(): BoardSnapshot {
    return { columns: this.columns, tasks: this.allTasks(), nextNumber: this.nextNumber };
  }

  // Columns

  get columns(): Column[] {
    return this.columnList.map((column) => ({ ...column }));
  }

  hasColumn(columnId: string): boolean {
    return this.order.has(columnId);
  }

  getColumn(columnId: string): Column {
    return { ...this.requireColumn(columnId) };
  }

  /** Inserts a column at `position` (default: last). */
  addColumn(input: ColumnInput, position: number = this.columnList.length): Column {
    const column = makeColumn(input);
    if (!Number.isInteger(position) || position < 0 || position > this.columnList.length) {
      throw new ValidationError(`column position out of range: ${position}`);
    }
    this.insertColumn(column, position);
    this.events.record({ type: "column.added", columnId: column.id });
    return { ...column };
  }

  renameColumn(columnId: string, name: string): Column {
    const column = this.requireColumn(columnId);
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      throw new ValidationError("column name must not be empty");
    }
    if (trimmed !== column.name) {
      column.name = trimmed;
      this.events.record({ type: "column.renamed", columnId, name: trimmed });
    }
    return { ...column };
  }

  /** Lowering a limit below the current count is allowed; it only stops new arrivals. */
  setWipLimit(columnId: string, limit: number | null): Column {
    const column = this.requireColumn(columnId);
    const next = validateWipLimit(limit);
    if (next !== column.wipLimit) {
      column.wipLimit = next;
      this.events.record({ type: "column.limit-changed", columnId, limit: next });
    }
    return { ...column };
  }

  removeColumn(columnId: string): void {
    this.requireColumn(columnId);
    const count = this.columnOrder(columnId).length;
    if (count > 0) {
      throw new ColumnNotEmptyError(columnId, count);
    }
    if (this.columnList.length === 1) {
      throw new ValidationError("a board needs at least one column");
    }
    this.columnList.splice(this.columnIndex(columnId), 1);
    this.order.delete(columnId);
    this.events.record({ type: "column.removed", columnId });
  }

  // Tasks

  get size(): number {
    return this.tasks.size;
  }

  hasTask(taskId: string): boolean {
    return this.tasks.has(taskId);
  }

  findTask(taskId: string): Task | undefined {
    const task = this.tasks.get(taskId);
    return task === undefined ? undefined : cloneTask(task);
  }

  getTask(taskId: string): Task {
    return cloneTask(this.requireTask(taskId));
  }

  tasksIn(columnId: string): Task[] {
    this.requireColumn(columnId);
    return this.columnOrder(columnId).map((id) => cloneTask(this.requireTask(id)));
  }

  /** Every task, column by column in column order, top to bottom within a column. */
  allTasks(): Task[] {
    return this.columnList.flatMap((column) => this.tasksIn(column.id));
  }

  positionOf(taskId: string): number {
    const task = this.requireTask(taskId);
    return this.columnOrder(task.columnId).indexOf(taskId);
  }

  isDone(taskId: string): boolean {
    return this.requireColumn(this.requireTask(taskId).columnId).done;
  }

  /** Adds a task at the bottom of its column. */
  createTask(input: NewTaskInput): Task {
    const columnId = input.columnId ?? this.firstColumn().id;
    const column = this.requireColumn(columnId);
    const now = this.clock.now().toISOString();
    const task: Task = {
      id: "",
      number: this.nextNumber,
      title: normalizeTitle(input.title),
      description: input.description ?? "",
      columnId,
      priority: validatePriority(input.priority ?? "medium"),
      assignees: normalizeAssignees(input.assignees ?? []),
      tags: normalizeTags(input.tags ?? []),
      createdAt: now,
      updatedAt: now,
    };
    task.id = this.idForNumber(task.number);
    if (this.tasks.has(task.id)) {
      throw new DuplicateIdError("task", task.id);
    }
    this.assertRoomIn(column);

    this.nextNumber += 1;
    this.tasks.set(task.id, task);
    this.columnOrder(columnId).push(task.id);
    this.events.record({ type: "task.created", taskId: task.id, columnId });
    return cloneTask(task);
  }

  /** An edit that changes nothing leaves the task, its timestamp, and the log untouched. */
  editTask(taskId: string, patch: TaskPatch): Task {
    const current = this.requireTask(taskId);
    const { task: next, changed } = applyPatch(current, patch);
    if (changed.length === 0) {
      return cloneTask(current);
    }
    next.updatedAt = this.clock.now().toISOString();
    this.tasks.set(taskId, next);
    this.events.record({ type: "task.edited", taskId, fields: changed });
    return cloneTask(next);
  }

  /**
   * Moves a task to `position` in the target column (default: the bottom).
   * Positions count the target column's tasks without the moving task, so
   * 0..length are valid. Moving a task to where it already is does nothing.
   */
  moveTask(taskId: string, columnId: string, position?: number): Task {
    const task = this.requireTask(taskId);
    const target = this.requireColumn(columnId);
    const from = task.columnId;
    const source = this.columnOrder(from);
    const sourceIndex = source.indexOf(taskId);
    const remaining = from === columnId ? source.filter((id) => id !== taskId) : this.columnOrder(columnId);
    const index = position ?? remaining.length;
    if (!Number.isInteger(index) || index < 0 || index > remaining.length) {
      throw new ValidationError(`position out of range: ${index}`);
    }
    if (from === columnId && index === sourceIndex) {
      return cloneTask(task);
    }
    if (from !== columnId) {
      this.assertRoomIn(target);
    }

    source.splice(sourceIndex, 1);
    this.columnOrder(columnId).splice(index, 0, taskId);
    const moved = { ...cloneTask(task), columnId, updatedAt: this.clock.now().toISOString() };
    this.tasks.set(taskId, moved);
    this.events.record({ type: "task.moved", taskId, from, to: columnId, position: index });
    return cloneTask(moved);
  }

  deleteTask(taskId: string): Task {
    const task = this.requireTask(taskId);
    const column = this.columnOrder(task.columnId);
    column.splice(column.indexOf(taskId), 1);
    this.tasks.delete(taskId);
    this.events.record({ type: "task.deleted", taskId, columnId: task.columnId });
    return cloneTask(task);
  }

  // Internals

  private insertColumn(column: Column, position: number): void {
    if (this.order.has(column.id)) {
      throw new DuplicateIdError("column", column.id);
    }
    this.columnList.splice(position, 0, column);
    this.order.set(column.id, []);
  }

  private firstColumn(): Column {
    const first = this.columnList[0];
    if (first === undefined) {
      throw new ValidationError("a board needs at least one column");
    }
    return first;
  }

  private columnIndex(columnId: string): number {
    return this.columnList.findIndex((column) => column.id === columnId);
  }

  private requireColumn(columnId: string): Column {
    const column = this.columnList[this.columnIndex(columnId)];
    if (column === undefined) {
      throw new NotFoundError("column", columnId);
    }
    return column;
  }

  private columnOrder(columnId: string): string[] {
    const ids = this.order.get(columnId);
    if (ids === undefined) {
      throw new NotFoundError("column", columnId);
    }
    return ids;
  }

  private requireTask(taskId: string): Task {
    const task = this.tasks.get(taskId);
    if (task === undefined) {
      throw new NotFoundError("task", taskId);
    }
    return task;
  }

  private assertRoomIn(column: Column): void {
    if (column.wipLimit !== null && this.columnOrder(column.id).length >= column.wipLimit) {
      throw new WipLimitError(column.id, column.wipLimit);
    }
  }
}
