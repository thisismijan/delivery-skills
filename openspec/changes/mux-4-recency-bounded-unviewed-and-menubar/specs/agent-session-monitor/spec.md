# Spec Delta

## Purpose

Restrict dashboard unviewed-completion flagging to recent (<= 24 hours) provider-flagged `finished_unviewed` sessions, sort menu-bar unviewed completions newest-first across CLI and native AppKit companions, and bypass provider polling caches during menu-bar emergency stop discovery.

## ADDED Requirements

### Requirement: Recency-bounded provider-flagged unviewed completions in dashboard UI
`monitor-ui.ts` SHALL classify a session as unviewed finished (`isUnviewedFinished` and `effectiveAttention`) if and only if `session.attention?.state === "finished_unviewed"` (regardless of whether the provider reports `session.status` as `"finished"`, `"idle"`, or `"active"`, matching `claude-code`, `cursor-ide`, `claude-desktop`, and menu-bar parity), the session is not marked viewed in `"delivery-monitor:viewed"` (or in-memory `viewedIds`), and its completion/activity timestamp (`attention.updatedAt` when present, otherwise `startedAt + max(0, durationSeconds) * 1000`) is a valid finite timestamp within 24 hours (`24 * 60 * 60 * 1000` ms) of the snapshot `generatedAt` timestamp (falling back to `Date.now()` when `generatedAt` is absent or invalid). Missing or unparseable timestamps (including invalid or empty `attention.updatedAt`) SHALL fail closed and MUST NOT be counted as unviewed. Dismissing an unviewed completion via `Mark viewed` or keyboard `v` SHALL persist to `"delivery-monitor:viewed"` and clear the unviewed badge and attention count.

#### Scenario: Stale finished or idle session older than 24 hours is excluded from unviewed and attention counts
- **GIVEN** a `"finished"` or `"idle"` session with `attention.state === "finished_unviewed"` whose completion/activity timestamp is more than 24 hours before `snapshot.generatedAt`
- **WHEN** `monitor-ui.ts` renders the dashboard
- **THEN** the session is not flagged as unviewed, does not render an `Unviewed` badge or `Mark viewed` button, and does not increment `kpi-attention`, `count-unviewed`, or the `document.title` attention count

#### Scenario: Session without provider finished_unviewed attention is not flagged unviewed
- **GIVEN** a recent `"finished"` or `"idle"` session whose `attention` is omitted or has a state other than `"finished_unviewed"`
- **WHEN** `monitor-ui.ts` renders the dashboard
- **THEN** the session is not flagged as unviewed and does not increment `kpi-attention`, `count-unviewed`, or the `document.title` attention count

#### Scenario: Invalid or missing completion timestamp fails closed
- **GIVEN** a session with `attention.state === "finished_unviewed"` and an invalid or missing timestamp (`startedAt` unparseable or invalid/empty `attention.updatedAt`)
- **WHEN** `monitor-ui.ts` renders the dashboard
- **THEN** the session fails closed as not unviewed and does not increment `kpi-attention`, `count-unviewed`, or `document.title`

#### Scenario: Recent provider-flagged finished or idle session is flagged unviewed and clears when marked viewed
- **GIVEN** a `"finished"` or `"idle"` session (such as `cursor-cloud`, `claude-code`, or `cursor-ide`) within 24 hours of `snapshot.generatedAt` (using valid `attention.updatedAt` precedence when present) with `attention.state === "finished_unviewed"` that is not recorded in `"delivery-monitor:viewed"`
- **WHEN** `monitor-ui.ts` renders the dashboard and the user clicks `Mark viewed` (or presses `v`)
- **THEN** the session initially renders as unviewed and increments `kpi-attention`, `count-unviewed`, and `document.title`, and after marking viewed those flags and counts clear and persist to `"delivery-monitor:viewed"`

### Requirement: Newest-first menu-bar unviewed ordering and fresh emergency stop discovery
`monitor-menubar.ts` and `AgentMonitorBar.swift` SHALL sort unviewed completions newest-first by completion timestamp (`attention.updatedAt` when present, else `startedAt + max(0, durationSeconds) * 1000`, with invalid timestamps sorted after valid timestamps) using deterministic ascending `session.id` tie-breaking across `swiftbar`, `json`, `text`, and native AppKit menu outputs. When `emergencyStopSessions` in `monitor-menubar.ts` polls the monitor server to discover killable targets, it SHALL request `/api/sessions?refresh=1` to bypass provider TTL caching while routine `pollMonitor` calls continue requesting `/api/sessions`.

#### Scenario: Multiple unviewed sessions appear newest-first with deterministic id tie-breaking
- **GIVEN** a monitor snapshot containing multiple `finished_unviewed` sessions with distinct completion timestamps and a tied timestamp pair in oldest-first snapshot order
- **WHEN** `monitor-menubar.ts` polls and formats `swiftbar`, `json`, and `text` outputs and `AgentMonitorBar.swift` rebuilds its menu
- **THEN** `groups.unviewed` in `json`, the `Unviewed` section in `swiftbar`, and the native AppKit menu list the newest completion first and break equal timestamps by ascending `session.id`

#### Scenario: Emergency stop target discovery bypasses provider TTL cache
- **GIVEN** a loopback monitor server polled by `emergencyStopSessions` without pre-supplied `targetIds`
- **WHEN** `emergencyStopSessions` fetches sessions to determine killable targets
- **THEN** it requests `GET /api/sessions?refresh=1` while routine `pollMonitor` requests `GET /api/sessions`
