# Design: Recency-Bounded Unviewed Completions and Newest-First Menu-Bar Ordering

## Context

`factory/scripts/monitor-ui.ts` renders the loopback mission-control dashboard from `MonitorSnapshot` payloads (`generatedAt`, `providers`, `sessions`), where each `AgentSession` carries `status`, `startedAt`, `durationSeconds`, and optional `attention: { state: "needs_input" | "finished_unviewed", reason: string }`. `factory/scripts/monitor-menubar.ts` and `factory/scripts/menubar/AgentMonitorBar.swift` consume the same `/api/sessions` endpoint, whose sessions are ordered oldest-first within each status rank by `aggregateSessions`.

## Decisions

### 1. Unified recency-bounded unviewed check in `monitor-ui.ts`

Introduce three small helpers alongside `effectiveAttention` and `isUnviewedFinished` (keeping all `monitor-ui.ts` edits localized to avoid merge conflicts with sibling UI work):

- `UNVIEWED_RECENCY_WINDOW_MS = 24 * 60 * 60 * 1000`.
- `snapshotNowMs()`: parses `state.snapshot.generatedAt` when valid and finite; falls back to `Date.now()` otherwise. Anchoring recency to `snapshot.generatedAt` matches server-side provider evaluation and keeps dashboard behavior deterministic in tests and replay.
- `sessionCompletionMs(s)`: if `s.attention && s.attention.updatedAt !== undefined`, parses `s.attention.updatedAt` (failing closed to `null` if invalid); otherwise parses `s.startedAt` (failing closed to `null` if missing or invalid) and adds `s.durationSeconds * 1000` when `durationSeconds` is a finite positive number.

`isUnviewedFinished(s)` returns `true` if and only if:
1. `s && s.attention && s.attention.state === "finished_unviewed"` (no `s.status === "finished"` guard, because `claude-code`, `cursor-ide`, and non-terminal `claude-desktop` providers emit `finished_unviewed` on `"idle"`/`"active"` sessions and the menu-bar companions gate on `attention.state === "finished_unviewed"`), AND
2. `!state.viewedIds[s.id] && !state.viewedKeys[sessionViewKey(s)]`, AND
3. `completedMs = sessionCompletionMs(s)` is non-null (`Number.isFinite`) and `(snapshotNowMs() - completedMs) <= UNVIEWED_RECENCY_WINDOW_MS`.

`effectiveAttention(s)` delegates `finished_unviewed` gating to `isUnviewedFinished(s)` (`return isUnviewedFinished(s) ? s.attention : null`). This guarantees a single source of truth across card styling, `document.title`, `kpi-attention`, `count-unviewed`, `filter-unviewed`, group unviewed counts, `Mark viewed`, and `Mark all viewed` without mutual recursion.

### 2. Newest-first unviewed ordering in `monitor-menubar.ts` and `AgentMonitorBar.swift`

- In `monitor-menubar.ts`, export `sessionCompletionMs(session)` computing `Date.parse(attention.updatedAt)` when present (failing closed to `-Infinity` if invalid) or `Date.parse(startedAt) + max(0, durationSeconds) * 1000` (failing closed to `-Infinity` if `startedAt` is invalid).
- When partitioning sessions into `groups` inside `pollMonitorWithCsrf`, sort `groups.unviewed` descending by `sessionCompletionMs` with deterministic ascending lexicographical tie-breaking by `session.id` (`a.id < b.id ? -1 : a.id > b.id ? 1 : 0`). Because `formatSwiftBar`, `formatJson`, and `formatPill` (`--format text`) all consume `MenubarState`, newest-first ordering applies consistently across all CLI formats.
- In `AgentMonitorBar.swift`, add optional `updatedAt: String?` on `SessionAttention`, parse ISO-8601 timestamps with both fractional-second and standard internet date-time formatters, compute `sessionCompletionTimestamp(_:)`, and sort the `unviewed` array via `sortUnviewedNewestFirst(_:)` (newest timestamp first, invalid/missing timestamps sorted last via `-Double.infinity`, deterministic ascending `id` tie-breaking) before calling `addSessionSection(to:title:icon:sessions:)`.

### 3. Cache bypass for emergency stop target discovery

- Add an optional `refresh?: boolean` flag on `pollMonitorWithCsrf` in `monitor-menubar.ts` that requests `${baseUrl}/api/sessions?refresh=1` when `true` and `${baseUrl}/api/sessions` otherwise.
- Pass `refresh: true` from `emergencyStopSessions` when fetching killable targets so emergency stop always sees fresh provider state rather than a TTL-cached snapshot, while regular menu-bar polling continues to use the cached `/api/sessions` endpoint.

## Risks / Trade-offs

- Existing UI tests that used bare `{ status: "finished" }` fixtures to assert unviewed badge or `v`-dismiss behavior depended on the previous overly broad rule; updating those fixtures to include `attention: { state: "finished_unviewed", reason: "..." }` aligns the suite with the intended contract while new tests explicitly lock down the fail-closed exclusions.
