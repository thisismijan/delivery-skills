import { Board, type BoardOptions, type Column } from "./board";
import { PersistenceError, TaskboardError, UnsupportedSchemaVersionError } from "./errors";
import { isPriority, type Task } from "./task";

export const SCHEMA_VERSION = 1;

export interface ColumnDocument {
  id: string;
  name: string;
  wipLimit: number | null;
  done: boolean;
}

export interface TaskDocument {
  id: string;
  number: number;
  title: string;
  description: string;
  columnId: string;
  priority: Task["priority"];
  assignees: string[];
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

/** Tasks are listed column by column, top to bottom, so their order is their position. */
export interface BoardDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  nextNumber: number;
  columns: ColumnDocument[];
  tasks: TaskDocument[];
}

export function toDocument(board: Board): BoardDocument {
  const snapshot = board.snapshot();
  return {
    schemaVersion: SCHEMA_VERSION,
    nextNumber: snapshot.nextNumber,
    columns: snapshot.columns.map((column) => ({ ...column })),
    tasks: snapshot.tasks.map((task) => ({ ...task, assignees: [...task.assignees], tags: [...task.tags] })),
  };
}

export function serializeBoard(board: Board, space?: number): string {
  return JSON.stringify(toDocument(board), null, space);
}

export function parseBoard(text: string, options?: BoardOptions): Board {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new PersistenceError(`not valid JSON: ${(error as Error).message}`);
  }
  return fromDocument(parsed, options);
}

/** Validates a document and rebuilds the board it describes. The document is not modified. */
export function fromDocument(document: unknown, options?: BoardOptions): Board {
  const doc = expectObject(document, "document");
  if (!("schemaVersion" in doc)) {
    throw new PersistenceError("document has no schemaVersion");
  }
  if (doc.schemaVersion !== SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(doc.schemaVersion);
  }
  const columns = expectArray(doc.columns, "columns").map((value, index) => readColumn(value, `columns[${index}]`));
  const tasks = expectArray(doc.tasks, "tasks").map((value, index) => readTask(value, `tasks[${index}]`));
  const nextNumber = expectPositiveInteger(doc.nextNumber, "nextNumber");
  try {
    return Board.fromSnapshot({ columns, tasks, nextNumber }, options);
  } catch (error) {
    if (error instanceof TaskboardError && !(error instanceof PersistenceError)) {
      throw new PersistenceError(`inconsistent board: ${error.message}`);
    }
    throw error;
  }
}

function readColumn(value: unknown, path: string): Column {
  const column = expectObject(value, path);
  const wipLimit = column.wipLimit === null ? null : expectPositiveInteger(column.wipLimit, `${path}.wipLimit`);
  return {
    id: expectString(column.id, `${path}.id`),
    name: expectString(column.name, `${path}.name`),
    wipLimit,
    done: expectBoolean(column.done, `${path}.done`),
  };
}

function readTask(value: unknown, path: string): Task {
  const task = expectObject(value, path);
  if (!isPriority(task.priority)) {
    throw new PersistenceError(`${path}.priority is not a known priority`);
  }
  return {
    id: expectString(task.id, `${path}.id`),
    number: expectPositiveInteger(task.number, `${path}.number`),
    title: expectString(task.title, `${path}.title`),
    description: expectString(task.description, `${path}.description`),
    columnId: expectString(task.columnId, `${path}.columnId`),
    priority: task.priority,
    assignees: expectStringArray(task.assignees, `${path}.assignees`),
    tags: expectStringArray(task.tags, `${path}.tags`),
    createdAt: expectString(task.createdAt, `${path}.createdAt`),
    updatedAt: expectString(task.updatedAt, `${path}.updatedAt`),
  };
}

function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PersistenceError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function expectArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new PersistenceError(`${path} must be an array`);
  }
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new PersistenceError(`${path} must be a string`);
  }
  return value;
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    throw new PersistenceError(`${path} must be a boolean`);
  }
  return value;
}

function expectPositiveInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new PersistenceError(`${path} must be a positive integer`);
  }
  return value;
}

function expectStringArray(value: unknown, path: string): string[] {
  return expectArray(value, path).map((item, index) => expectString(item, `${path}[${index}]`));
}
