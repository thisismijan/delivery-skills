# Proposal: Recency-Bounded Unviewed Completions and Newest-First Menu-Bar Ordering

## Why

In the dashboard UI (`factory/scripts/monitor-ui.ts`), `isUnviewedFinished` currently flags every session with `status === "finished"` as unviewed until the user dismisses it, even when the provider omitted `attention.state === "finished_unviewed"` or when the session finished more than 24 hours earlier. Furthermore, `effectiveAttention` does not enforce the 24-hour recency cutoff on `finished_unviewed` sessions, allowing stale completions to inflate attention badges and counts. In the menu-bar companions (`factory/scripts/monitor-menubar.ts` and `factory/scripts/menubar/AgentMonitorBar.swift`), unviewed completions appear in oldest-first snapshot order, burying fresh completions beneath older ones. Additionally, `emergencyStopSessions` in `monitor-menubar.ts` currently polls `/api/sessions` without `?refresh=1`, risking stale cached targets after MUX-1 introduced TTL provider caching.

## What Changes

- Update `isUnviewedFinished` and `effectiveAttention` (with shared completion-timestamp and 24-hour recency helpers) in `factory/scripts/monitor-ui.ts` so a session counts as unviewed only when `attention.state === "finished_unviewed"` (regardless of whether the provider reports `status` as `"finished"`, `"idle"`, or `"active"`, matching `claude-code`, `cursor-ide`, `claude-desktop`, and `cursor-cloud` providers and the menu-bar companions), it has not been dismissed in `"delivery-monitor:viewed"` (or in-memory `viewedIds`), and its completion/activity timestamp (`attention.updatedAt` when present, else `startedAt + durationSeconds * 1000`) is valid and within 24 hours (`24 * 60 * 60 * 1000` ms) of the snapshot `generatedAt` timestamp (failing closed on missing or unparseable dates).
- Preserve existing client-side `"delivery-monitor:viewed"` dismiss behavior (`Mark viewed` button and `v` keyboard shortcut).
- Sort `groups.unviewed` newest-first by completion timestamp (`attention.updatedAt` when present, else `startedAt + durationSeconds * 1000`, with deterministic ascending `session.id` tie-breaking) in `factory/scripts/monitor-menubar.ts` across `swiftbar`, `json`, and `text` outputs, and apply the same newest-first ordering in `factory/scripts/menubar/AgentMonitorBar.swift` when rebuilding the native AppKit menu.
- Update `emergencyStopSessions` in `factory/scripts/monitor-menubar.ts` to request `/api/sessions?refresh=1` when polling target sessions so emergency stop bypasses the provider TTL cache.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Enforce provider-flagged, recency-bounded (24-hour) unviewed completion semantics in the dashboard UI, sort menu-bar unviewed completions newest-first with deterministic `id` tie-breaking across CLI and native Swift companions, and bypass provider polling cache during menu-bar emergency stop discovery.

## Impact

- Scoped strictly to `factory/scripts/monitor-ui.ts` (confined to `isUnviewedFinished`, `effectiveAttention`, and recency helpers), `factory/scripts/monitor-ui.test.ts`, `factory/scripts/monitor-menubar.ts`, `factory/scripts/monitor-menubar.test.ts`, and `factory/scripts/menubar/AgentMonitorBar.swift`.
- Preserves existing `"delivery-monitor:viewed"` localStorage format, `needs_input` attention semantics, and normal cached `/api/sessions` polling in `pollMonitor`.

## Out of Scope

- Server-side cross-device persistence of viewed session state.
- Changes to the 24-hour `UNVIEWED_FINISH_WINDOW_MS` constant inside `cursor-cloud-provider.ts`.
- Desktop sound or browser notification permission workflows.
