# Proposal: Accurate Timeline Wait Math, Time-Axis Ticks, and Hover Tooltips

## Why

The Timeline Flight Recorder in `factory/scripts/monitor-timeline.ts` currently includes `"idle"` in `HUMAN_WAIT_STATES` and backfills the unobserved gap between `session.startedAt` and the first recorded sample using the first observed state. As a result, long-lived idle sessions or sessions started hours before monitoring began inflate `totalHumanWaitMs`, per-session `humanWaitMs`, and `longestWaitSession`. In the dashboard Timeline view (`factory/scripts/monitor-ui.ts`), the Gantt chart also lacks time-axis ticks across the header and omits start/end timestamps from segment hover tooltips, making intervals hard to interpret at a glance.

## What Changes

- Remove `"idle"` from `HUMAN_WAIT_STATES` in `factory/scripts/monitor-timeline.ts` so only `"needs_input"` and `"finished_unviewed"` count toward human wait time.
- Stop backfilling the unobserved pre-sample gap from `session.startedAt` to the first observed sample in `buildTimelineFromSamples` (and `buildTimelineFromSnapshots`), while clamping all reconstructed intervals and wait/active totals strictly within `[windowStart, windowEnd]` (`24h` or `7d`) with non-negative durations.
- Preserve the existing `TimelineReport` JSON schema fields unchanged.
- Render evenly spaced time-axis ticks across the timeline header in `factory/scripts/monitor-ui.ts` aligned with the Gantt bar column and formatted readably for `24h` vs `7d`.
- Attach plain-text `title` tooltips to every timeline segment showing the human-readable state label, start time, end time, and formatted duration, using strictly `textContent` / `setAttribute("title", ...)` DOM construction without HTML-injecting APIs.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Restrict timeline human wait accounting to `"needs_input"` and `"finished_unviewed"`, eliminate pre-sample `startedAt` backfill, enforce strict window clamping, and render time-axis ticks plus plain-text segment tooltips in the Timeline view.

## Impact

- Scoped to `factory/scripts/monitor-timeline.ts`, `factory/scripts/monitor-timeline.test.ts`, the Timeline CSS and rendering section of `factory/scripts/monitor-ui.ts`, `factory/scripts/monitor-ui.test.ts`, and the `/api/timeline` expectation in `factory/scripts/monitor-server.test.ts`.
- Preserves JSONL history file format, retention compaction, heartbeat defaults, and the `TimelineReport` Zod schema.

## Out of Scope

- Changes to the JSONL timeline file format, retention compaction, or heartbeat interval defaults.
- Zoom, pan, or custom arbitrary date-range pickers in the Timeline UI.
- Changes to how providers classify `needs_input` or `finished_unviewed` attention states.
