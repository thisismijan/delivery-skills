import { systemClock, type Clock } from "./clock";
import type { EditableField } from "./task";

export type BoardEvent =
  | { type: "task.created"; taskId: string; columnId: string }
  | { type: "task.edited"; taskId: string; fields: EditableField[] }
  | { type: "task.moved"; taskId: string; from: string; to: string; position: number }
  | { type: "task.deleted"; taskId: string; columnId: string }
  | { type: "column.added"; columnId: string }
  | { type: "column.renamed"; columnId: string; name: string }
  | { type: "column.limit-changed"; columnId: string; limit: number | null }
  | { type: "column.removed"; columnId: string };

export type BoardEventType = BoardEvent["type"];

/** An event as stored: numbered from 1 in the order recorded, and timestamped. */
export type RecordedEvent = BoardEvent & { seq: number; at: string };

export type EventListener = (event: RecordedEvent) => void;

export class EventLog {
  private readonly recorded: RecordedEvent[] = [];
  private readonly listeners = new Set<EventListener>();
  private nextSeq = 1;

  constructor(private readonly clock: Clock = systemClock) {}

  record(event: BoardEvent): RecordedEvent {
    const entry = { ...event, seq: this.nextSeq++, at: this.clock.now().toISOString() } as RecordedEvent;
    this.recorded.push(entry);
    for (const listener of [...this.listeners]) {
      listener(entry);
    }
    return entry;
  }

  get size(): number {
    return this.recorded.length;
  }

  all(): RecordedEvent[] {
    return [...this.recorded];
  }

  /** Events recorded after the one numbered `seq`. */
  since(seq: number): RecordedEvent[] {
    return this.recorded.filter((entry) => entry.seq > seq);
  }

  forTask(taskId: string): RecordedEvent[] {
    return this.recorded.filter((entry) => "taskId" in entry && entry.taskId === taskId);
  }

  ofType<T extends BoardEventType>(type: T): Extract<RecordedEvent, { type: T }>[] {
    return this.recorded.filter((entry): entry is Extract<RecordedEvent, { type: T }> => entry.type === type);
  }

  last(): RecordedEvent | undefined {
    return this.recorded[this.recorded.length - 1];
  }

  /** Returns a function that removes the listener again. */
  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
