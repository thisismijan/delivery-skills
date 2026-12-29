# Spec Delta

## Purpose

Ensure Timeline Flight Recorder human-wait calculations exclude `"idle"` sessions, never backfill unobserved pre-sample gaps from `startedAt`, stay strictly clamped to the selected `24h` or `7d` window, and render aligned time-axis ticks plus plain-text hover tooltips in the Timeline dashboard view.

## ADDED Requirements

### Requirement: Accurate bounded timeline wait calculations
`HUMAN_WAIT_STATES` in `factory/scripts/monitor-timeline.ts` SHALL include only `"needs_input"` and `"finished_unviewed"` and SHALL exclude `"idle"`, `"active"`, and `"finished"`. `buildTimelineFromSamples` (and `buildTimelineFromSnapshots`) SHALL reconstruct intervals strictly from observed sample timestamps without backfilling the gap between `session.startedAt` and the first observed sample, and SHALL clamp every emitted interval, per-session `activeMs`/`humanWaitMs`, `totalActiveMs`, `totalHumanWaitMs`, and `longestWaitSession.waitMs` to `[windowStart, windowEnd]` (`24h` or `7d`) while preserving all existing `TimelineReport` JSON schema fields.

#### Scenario: Idle intervals and pre-sample startedAt gaps add zero human wait time
- **GIVEN** timeline samples where one session stays in `"idle"` state and another session has `startedAt` hours before its first recorded sample in `"needs_input"` or `"finished_unviewed"` state
- **WHEN** `buildTimelineFromSamples` or `buildTimelineFromSnapshots` builds a `TimelineReport`
- **THEN** `"idle"` intervals add `0` to `humanWaitMs` and `totalHumanWaitMs`, the pre-sample gap from `startedAt` to the first observed sample is not backfilled as wait time or active time, and only the observed intervals inside the window contribute to wait totals

#### Scenario: Multi-day samples and out-of-window samples stay strictly clamped to 24h or 7d bounds
- **GIVEN** timeline samples spanning longer than the requested `24h` or `7d` window, including samples before `windowStart`, samples straddling `windowStart`, and samples after `windowEnd`
- **WHEN** `buildTimelineFromSamples` computes reports for `"24h"` and `"7d"`
- **THEN** every emitted interval satisfies `windowStart <= start < end <= windowEnd` with `durationMs === end - start`, every session's `humanWaitMs` and `activeMs` are non-negative and `<= windowHours * 3_600_000`, and `totalHumanWaitMs` / `totalActiveMs` equal the exact sums of the clamped intervals

### Requirement: Timeline view time-axis ticks and plain-text segment hover tooltips
When rendering a non-empty `TimelineReport` in `factory/scripts/monitor-ui.ts`, the Timeline view SHALL render evenly spaced time-axis ticks across the timeline header aligned with the Gantt track column (formatted readably for `24h` vs `7d`) and SHALL attach a plain-text `title` tooltip to every timeline segment containing the state label, start time, end time, and formatted duration. All DOM construction SHALL use `textContent` and `title` / `setAttribute("title", ...)` strictly without `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.

#### Scenario: Non-empty TimelineReport renders aligned time-axis ticks and segment tooltips for 24h and 7d windows
- **GIVEN** a non-empty `TimelineReport` for `"24h"` and `"7d"` windows with intervals across states (`"active"`, `"needs_input"`, `"finished_unviewed"`, `"idle"`, `"finished"`)
- **WHEN** the user views the Timeline tab and switches between `"24h"` and `"7d"`
- **THEN** evenly spaced time-axis ticks span `windowStart` to `windowEnd` across the timeline header aligned with the Gantt column, and every segment bar carries a plain-text `title` attribute naming its state, start time, end time, and duration

#### Scenario: Hostile text in timeline tasks or state labels stays inert plain text
- **GIVEN** a `TimelineReport` containing HTML/script-like strings in session metadata or interval fields
- **WHEN** the Timeline view renders
- **THEN** all labels, ticks, and segment `title` attributes contain inert plain text and the rendered dashboard script uses no HTML-injecting APIs
