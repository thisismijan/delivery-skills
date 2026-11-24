import { Board, type BoardOptions, type ColumnInput } from "../src/board";
import { manualClock } from "../src/clock";

export const START = "2024-03-01T09:00:00.000Z";

/** A board on a clock that ticks one second per reading, so timestamps are distinct. */
export function makeBoard(columns?: ColumnInput[], options: BoardOptions = {}): Board {
  return new Board(columns, { clock: manualClock(START, 1000), ...options });
}

export function ids(tasks: readonly { id: string }[]): string[] {
  return tasks.map((task) => task.id);
}
