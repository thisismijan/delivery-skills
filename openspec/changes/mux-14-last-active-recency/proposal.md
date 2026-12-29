# Proposal: Last-Active Session Recency Display (MUX-14)

## Why

Long-lived Cursor IDE chats remain open for days or weeks while still receiving fresh turns today. Session cards in the monitor dashboard currently render only elapsed duration since `startedAt` (for example `12d 19h`), making recently active chats look stale at a glance even though `cursor-ide-provider.ts` already parses each composer's `updatedAtMs` internally.

## What Changes

1. **`factory/scripts/monitor-types.ts`:** Add optional `lastActiveAt` (`z.string().optional()`) ISO-8601 timestamp metadata to the `AgentSession` schema so existing providers and menu-bar clients remain backwards-compatible.
2. **`factory/scripts/cursor-ide-provider.ts`:** Preserve genuine update timestamps (`lastUpdatedAt` / `updatedAt`) without fabricating `updatedAtMs` from `createdAt`, and populate `lastActiveAt` on returned `AgentSession` records whenever a valid `updatedAtMs` is present while preserving `startedAt` and `durationSeconds` from `createdAt`.
3. **`factory/scripts/monitor-ui.ts`:** Add `formatRecency(lastActiveAt, nowMs)` and update `renderCard` so sessions with a valid `lastActiveAt` render concise human-readable recency (for example `active 3m ago`) in the `.duration` badge while preserving the full `formatDuration(s.durationSeconds)` elapsed duration since `startedAt` in the element's `title` tooltip. Sessions without `lastActiveAt` (or with an invalid timestamp) fall back cleanly to the existing `formatDuration(s.durationSeconds)` display.

## Out of Scope

- Backfilling `lastActiveAt` across non-Cursor-IDE providers (`claude-code`, `codex-cli`, `cursor-cli`, `cursor-cloud`, `claude-desktop`, `delivery`).
- Changing default session sort order in `aggregateSessions` or menu-bar companions.
- Changing Timeline Flight Recorder interval construction or wait math.

## Impact

- Backwards-compatible additive schema change on `AgentSession`.
- Deterministic recency rendering anchored to snapshot `generatedAt` (with `Date.now()` fallback) using `textContent`-only DOM construction.
