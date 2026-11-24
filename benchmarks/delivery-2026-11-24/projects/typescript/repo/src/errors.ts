/**
 * Every error the library throws on purpose extends TaskboardError, so callers
 * can tell a rejected operation apart from a programming mistake.
 */
export class TaskboardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** An argument was malformed: an empty title, a bad tag, an out-of-range position. */
export class ValidationError extends TaskboardError {}

export type EntityKind = "task" | "column";

export class NotFoundError extends TaskboardError {
  readonly kind: EntityKind;
  readonly id: string;

  constructor(kind: EntityKind, id: string) {
    super(`${kind} not found: ${id}`);
    this.kind = kind;
    this.id = id;
  }
}

export class DuplicateIdError extends TaskboardError {
  readonly kind: EntityKind;
  readonly id: string;

  constructor(kind: EntityKind, id: string) {
    super(`${kind} already exists: ${id}`);
    this.kind = kind;
    this.id = id;
  }
}

/** A task was about to enter a column that already holds its work-in-progress limit. */
export class WipLimitError extends TaskboardError {
  readonly columnId: string;
  readonly limit: number;

  constructor(columnId: string, limit: number) {
    super(`column ${columnId} is at its limit of ${limit} tasks`);
    this.columnId = columnId;
    this.limit = limit;
  }
}

export class ColumnNotEmptyError extends TaskboardError {
  readonly columnId: string;
  readonly count: number;

  constructor(columnId: string, count: number) {
    super(`column ${columnId} still holds ${count} task(s)`);
    this.columnId = columnId;
    this.count = count;
  }
}

/** A saved board could not be read back. */
export class PersistenceError extends TaskboardError {}

export class UnsupportedSchemaVersionError extends PersistenceError {
  readonly version: unknown;

  constructor(version: unknown) {
    super(`unsupported schema version: ${String(version)}`);
    this.version = version;
  }
}
