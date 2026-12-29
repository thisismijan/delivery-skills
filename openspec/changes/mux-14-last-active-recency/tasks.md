# Tasks: Last-Active Session Recency Display (MUX-14)

## 1. Tests (Red Gate)

- [x] 1.1 Add unit tests in `factory/scripts/cursor-ide-provider.test.ts` verifying:
  - A composer with a valid `lastUpdatedAt` / `updatedAt` newer than `createdAt` produces an `AgentSession` passing `AgentSession.parse(...)` with `lastActiveAt` equal to `new Date(updatedAtMs).toISOString()` while preserving `startedAt` from `createdAt` and `durationSeconds` from `startedAt`.
  - A composer with missing or invalid `lastUpdatedAt` / `updatedAt` omits `lastActiveAt` cleanly and still passes `AgentSession.parse(...)`.
- [x] 1.2 Add unit tests at the bottom of `factory/scripts/monitor-ui.test.ts` verifying:
  - Sessions with both `startedAt` and `lastActiveAt` render human-readable recency (`active just now`, `active 3m ago`, `active <h>h ago`, `active <d>d ago`) in `.duration` with `formatDuration(s.durationSeconds)` in the element `title` tooltip, using `textContent`-only DOM construction.
  - Sessions omitting `lastActiveAt` or carrying an invalid `lastActiveAt` validate cleanly against `MonitorSnapshot.parse(...)` and fall back to existing `formatDuration(s.durationSeconds)` display.
- [x] 1.3 Run targeted tests and confirm the new MUX-14 tests fail before implementation.

## 2. Implementation (Green Gate)

- [x] 2.1 Implement optional `lastActiveAt: z.string().optional()` on `AgentSession` in `factory/scripts/monitor-types.ts`.
- [x] 2.2 Implement `lastActiveAt` population from valid `composer.updatedAtMs` (omitted when absent/invalid) in `factory/scripts/cursor-ide-provider.ts`.
- [x] 2.3 Implement `formatRecency` and recency badge + duration tooltip rendering in `factory/scripts/monitor-ui.ts` within the disjoint edit boundaries.

## 3. Verification

- [x] 3.1 Run `bun run check` inside `factory/` and confirm zero lint/typecheck errors.
- [x] 3.2 Run `bun test --timeout 30000 scripts/cursor-ide-provider.test.ts scripts/monitor-ui.test.ts scripts/monitor-server.test.ts` and confirm all tests pass.
