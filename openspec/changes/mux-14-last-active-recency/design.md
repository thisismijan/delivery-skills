# Design: Last-Active Session Recency Display (MUX-14)

## Contract (`factory/scripts/monitor-types.ts`)

Add `lastActiveAt: z.string().optional()` to `AgentSession` alongside `startedAt: z.string()`. Keeping the field optional guarantees zero breakage for providers that do not emit `lastActiveAt` and for external menu-bar clients consuming `MonitorSnapshot`.

## Cursor IDE Provider (`factory/scripts/cursor-ide-provider.ts`)

- In `parseComposerObject`, parse `updatedAtMs` exclusively from `obj.lastUpdatedAt` or `obj.updatedAt` (removing the fallback to `createdAtMs`).
- In `mergeComposer`, compare `existing.updatedAtMs ?? existing.createdAtMs ?? 0` vs `incoming.updatedAtMs ?? incoming.createdAtMs ?? 0` so primary-record selection keeps identical tie-breaking when only `createdAtMs` exists, while `updatedAtMs` remains the maximum genuine update timestamp across merged DB records (or `undefined` if none had one).
- In `listSessions`:
  - Continue using `const updatedAtMs = composer.updatedAtMs ?? composer.createdAtMs` for idle/active windowing, unread checks, and candidate ordering.
  - Continue setting `startedAt` from `composer.createdAtMs ?? updatedAtMs` and `durationSeconds` from `nowMs - startedAtMs`.
  - Check `const validUpdatedAtMs = composer.updatedAtMs === undefined ? undefined : toValidDateMs(composer.updatedAtMs)`. When defined, include `lastActiveAt: safeIsoTimestamp(validUpdatedAtMs, nowMs)` on the returned `AgentSession`; otherwise omit `lastActiveAt` cleanly.

## Monitor Dashboard UI (`factory/scripts/monitor-ui.ts`)

- Add `formatRecency(lastActiveAt, nowMs)` immediately after `formatDuration`:
  - Returns `null` when `lastActiveAt` is missing, blank, or unparseable (`!isFinite(Date.parse(lastActiveAt))`).
  - Clamps negative deltas (`diffSec = Math.max(0, Math.floor((refMs - ts) / 1000))`).
  - Formats `< 60s` as `"active just now"`, `< 60m` as `"active <m>m ago"`, `< 24h` as `"active <h>h ago"`, and `>= 24h` as `"active <d>d ago"`.
- In `renderCard(s)`:
  - Resolve reference time from `state.snapshot && state.snapshot.generatedAt` via `Date.parse(...)`, falling back to `Date.now()` when absent or non-finite, ensuring deterministic rendering for snapshots and tests.
  - Compute `recencyText = formatRecency(s.lastActiveAt, refMs)`.
  - Create `durationEl = el("span", "duration", recencyText || durationText)` using `textContent`-only DOM helpers.
  - When `recencyText` is non-null, call `setNodeTitle(durationEl, "Total duration since start: " + durationText + " (started " + s.startedAt + ", last active " + s.lastActiveAt + ")")` so hover tooltips always expose full duration since `startedAt`.
  - When `recencyText` is `null`, leave the badge identical to the previous `formatDuration(s.durationSeconds)` output with no extra tooltip.
