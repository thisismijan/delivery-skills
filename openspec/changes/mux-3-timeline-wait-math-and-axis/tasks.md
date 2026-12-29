## 1. Tests

- [x] 1.1 Add unit tests in `factory/scripts/monitor-timeline.test.ts` proving `HUMAN_WAIT_STATES` contains only `"needs_input"` and `"finished_unviewed"` (zero wait for `"idle"`), pre-sample `startedAt` gaps are never backfilled (single-sample and multi-sample paths), and intervals plus wait/active totals clamp strictly to `[windowStart, windowEnd]` for `24h` and `7d` (including samples before `windowStart` and after `windowEnd`).
- [x] 1.2 Add DOM tests in `factory/scripts/monitor-ui.test.ts` proving `renderTimeline` renders evenly spaced time-axis ticks across the timeline header for `24h` and `7d` windows, attaches plain-text `title` tooltips (state label, start time, end time, duration) to every segment bar, distinguishes `"idle"` from human-wait bars, and keeps hostile text strictly plain text without HTML-injecting APIs.
- [x] 1.3 Update the `/api/timeline` expectation in `factory/scripts/monitor-server.test.ts` to assert accurate wait math without idle/pre-sample backfill.

## 2. Implementation

- [x] 2.1 Remove `"idle"` from `HUMAN_WAIT_STATES` and eliminate pre-sample `startedAt` backfill in `buildTimelineFromSamples` inside `factory/scripts/monitor-timeline.ts`, preserving `TimelineReport` schema fields and strict `[windowStart, windowEnd]` clamping.
- [x] 2.2 Add aligned time-axis ticks, readable `24h`/`7d` tick formatting, `"idle"` bar styling, and plain-text segment `title` tooltips (state, start time, end time, duration) strictly within the Timeline CSS and rendering helpers of `factory/scripts/monitor-ui.ts`.
- [x] 2.3 Run `bun run check` and `bun test --timeout 30000 scripts/monitor-timeline.test.ts scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` inside `factory/` and mark all tasks complete.
