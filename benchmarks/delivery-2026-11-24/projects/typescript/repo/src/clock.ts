export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface ManualClock extends Clock {
  advance(ms: number): void;
  set(date: Date | string): void;
}

/**
 * A clock that only moves when told to. With `stepMs` it also moves forward by
 * that amount after every reading, which keeps timestamps distinct in tests.
 */
export function manualClock(start: Date | string, stepMs = 0): ManualClock {
  let current = new Date(start).getTime();
  if (Number.isNaN(current)) {
    throw new RangeError(`invalid start time: ${String(start)}`);
  }
  return {
    now() {
      const reading = new Date(current);
      current += stepMs;
      return reading;
    },
    advance(ms: number) {
      current += ms;
    },
    set(date: Date | string) {
      current = new Date(date).getTime();
    },
  };
}
