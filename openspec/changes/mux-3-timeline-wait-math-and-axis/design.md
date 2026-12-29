# Design: Accurate Timeline Wait Math, Time-Axis Ticks, and Hover Tooltips

## Context

`factory/scripts/monitor-timeline.ts` reconstructs per-session state intervals (`TimelineInterval[]`) and aggregate active / human-wait totals (`TimelineReport`) from recorded `TimelineSample` points. `factory/scripts/monitor-ui.ts` renders `TimelineReport` as a Gantt chart inside `#timeline-panel`.

## Decisions

### 1. Narrow `HUMAN_WAIT_STATES`

Update `HUMAN_WAIT_STATES` in `factory/scripts/monitor-timeline.ts` to contain only:

- `"needs_input"`
- `"finished_unviewed"`

Sessions in `"idle"`, `"active"`, or `"finished"` states contribute `0` to per-session `humanWaitMs`, `totalHumanWaitMs`, and `longestWaitSession`.

### 2. Remove Pre-Sample `startedAt` Backfill and Enforce Window Bounds

In `buildTimelineFromSamples`:

- Remove the `if (!acc.seen)` backfill that synthesized an interval `[startedAtMs, current.atMs]` before the first observed sample.
- Construct raw intervals strictly from observed sample transitions: for sample `i` at `current.atMs`, project forward only to `effectiveEndMs = Math.min(nextAtMs, current.atMs + maxSampleGapMs)` where `nextAtMs` is `sorted[i + 1].atMs` or `windowEndMs`.
- Drop samples with `atMs > windowEndMs` or invalid timestamps before interval reconstruction.
- Clip every raw interval to `[windowStartMs, windowEndMs]` (`startMs = Math.max(raw.startMs, windowStartMs)`, `endMs = Math.min(raw.endMs, windowEndMs)`), skipping any interval with `endMs <= startMs`.
- Compute `activeMs`, `humanWaitMs`, `totalActiveMs`, `totalHumanWaitMs`, and `longestWaitSession` exclusively from the clipped intervals. Every interval duration, per-session `activeMs`/`humanWaitMs`, and `longestWaitSession.waitMs` is therefore non-negative and guaranteed `<= windowHours * 3_600_000`.
- Preserve every field and type in `TimelineReport`, `TimelineSessionRow`, `TimelineInterval`, and `LongestWaitSession`.

### 3. Evenly Spaced Time-Axis Ticks in `monitor-ui.ts`

In `renderTimeline(report)` (confined strictly to the Timeline CSS and rendering helpers of `factory/scripts/monitor-ui.ts`):

- When `sessions.length > 0` and `windowStart` / `windowEnd` parse to a valid positive span, prepend a `.timeline-axis-row` inside `#timeline-rows` using the same two-column grid (`minmax(180px, 260px) 1fr`, `gap: 10px`) as `.timeline-row` so the tick track aligns exactly with `.timeline-track`.
- Render 5 evenly spaced `.timeline-tick` elements at `0%`, `25%`, `50%`, `75%`, and `100%` of `[winStart, winEnd]`.
- Format ticks deterministically using local `Date` fields (`MMM D HH:MM` for `7d` and endpoints of `24h`, `HH:MM` for interior `24h` ticks) so labels stay compact and readable without locale-dependent punctuation quirks.
- Anchor start tick left (`transform: none`), interior ticks centered (`transform: translateX(-50%)`), and end tick right (`transform: translateX(-100%)`) to prevent overflow.

### 4. Plain-Text Segment Tooltips and Idle Bar Styling

- Map `"idle"` in `timelineStateClass` to `"state-idle"` (muted neutral bar + legend entry) so idle intervals are visually distinct from `"needs_input"` / `"finished_unviewed"` human-wait bars (`"state-wait"`).
- Build a plain-text tooltip for every segment showing:
  `<State label>: <Start timestamp> - <End timestamp> (<formatted duration>)`
  (e.g., `Needs input: Oct 29 10:00 - Oct 29 11:30 (1h 30m)`).
- Set both `bar.title` and `bar.setAttribute("title", tooltip)` (guarded when `setAttribute` exists) and construct all DOM nodes exclusively via `document.createElement` and `textContent`. Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.

## Risks / Trade-offs

- A single freshly recorded sample at `at === now` has zero elapsed observed duration and therefore produces zero intervals and `totalHumanWaitMs: 0` instead of backfilling from `startedAt`. Existing `/api/timeline` tests that relied on idle backfill (`monitor-server.test.ts` and `monitor-timeline.test.ts`) are updated to assert the accurate wait math.
