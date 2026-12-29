# Spec: Monitor Last-Active Recency

## ADDED Requirements

### Requirement: Optional `lastActiveAt` metadata on `AgentSession`
`AgentSession` in `factory/scripts/monitor-types.ts` SHALL define an optional `lastActiveAt` string field (`z.string().optional()`) representing the ISO-8601 timestamp of the session's most recent activity, preserving backwards compatibility for providers that omit it.

#### Scenario: Snapshot validation accepts sessions with and without `lastActiveAt`
- **WHEN** `MonitorSnapshot.parse(...)` validates a snapshot containing one session with an ISO-8601 `lastActiveAt` and another session omitting `lastActiveAt`
- **THEN** schema validation succeeds for both sessions without modifying or rejecting either record.

### Requirement: Cursor IDE provider emits `lastActiveAt` from valid `updatedAtMs`
`cursor-ide-provider.ts` SHALL populate `lastActiveAt` with the ISO-8601 timestamp for `composer.updatedAtMs` whenever a valid update timestamp (`lastUpdatedAt` or `updatedAt`) is present, and SHALL omit `lastActiveAt` whenever no valid update timestamp is present.

#### Scenario: Long-lived Cursor IDE composer with recent activity
- **WHEN** a Cursor IDE composer has `createdAt` earlier than `lastUpdatedAt` (both valid timestamps within the idle window)
- **THEN** `listSessions` produces an `AgentSession` that passes `AgentSession.parse(...)` with `startedAt` equal to `new Date(createdAt).toISOString()`, `durationSeconds` computed from `startedAt`, and `lastActiveAt` equal to `new Date(lastUpdatedAt).toISOString()`.

#### Scenario: Cursor IDE composer with missing or invalid update timestamp
- **WHEN** a Cursor IDE composer has a valid `createdAt` but omits `lastUpdatedAt`/`updatedAt` or carries an out-of-range/invalid update timestamp
- **THEN** `listSessions` produces an `AgentSession` that passes `AgentSession.parse(...)` with `lastActiveAt` omitted (`undefined`).

### Requirement: Session card renders recency badge with full duration tooltip and fallback
`monitor-ui.ts` SHALL render human-readable recency since `lastActiveAt` in the session card's `.duration` badge when `lastActiveAt` parses to a finite timestamp, attach the full elapsed duration since `startedAt` (`formatDuration(s.durationSeconds)`) in the element's `title` tooltip, and fall back to `formatDuration(s.durationSeconds)` when `lastActiveAt` is absent or invalid.

#### Scenario: Card with valid `startedAt` and `lastActiveAt`
- **WHEN** `renderCard` renders a session with `startedAt` 12 days 19 hours earlier (`durationSeconds: 1105200`) and `lastActiveAt` 3 minutes before the snapshot's `generatedAt`
- **THEN** the `.duration` element's `textContent` is `"active 3m ago"` and its `title` attribute includes `"12d 19h"` along with start and last-active metadata, constructed solely via `textContent`.

#### Scenario: Card without `lastActiveAt` or with invalid `lastActiveAt`
- **WHEN** `renderCard` renders a session whose `lastActiveAt` is omitted or unparseable (for example `"not-a-date"`)
- **THEN** the `.duration` element's `textContent` equals `formatDuration(s.durationSeconds)` and no recency tooltip replaces the fallback display.
