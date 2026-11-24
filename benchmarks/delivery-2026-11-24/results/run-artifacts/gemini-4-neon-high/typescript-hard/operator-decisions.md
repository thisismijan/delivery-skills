# Operator Decisions

## Step 5a — Test seam approval (LOCAL-1)

**Question:** Approve the derived test seams for `LOCAL-1` (Undo and redo for task operations) before authoring the OpenSpec change:
1. `Board` public API + `board.events` (`EventLog`) in `src/board.ts` and `src/events.ts`, using `manualClock` / `Clock` from `src/clock.ts` as the controlled time boundary.
   - Catches: create/edit/move/delete undo and redo state restoration (fields, timestamps, ids, non-reused task numbers, column placement and ordering), `canUndo()`/`canRedo()`, redo clearing on new operations vs preservation on throwing/no-op operations, `historyLimit` enforcement/eviction/zero/validation, column operations clearing history on success (not on failure), WIP-limit bypass on undo/redo, `Board.fromSnapshot` empty initial history, and `history.undone`/`history.redone` event recording without `task.*` events.
   - Misses: JSON/document loading entry points (`parseBoard`, `fromDocument`) and out-of-scope web client keyboard handling.
2. Persistence entry points (`parseBoard`, `fromDocument`, `serializeBoard`, `toDocument`) in `src/persistence.ts`.
   - Catches: boards loaded from serialized JSON or document objects start with an empty undo/redo history.
   - Misses: in-memory task history operations (covered by seam 1).

Why smallest complete proof: both seams already exist in the public API, require no new test-only exports or internal hooks, and together cover every acceptance criterion and numbered rule in `LOCAL-1`.

**Decision:** Approved as proposed (recommended default: use the existing public `Board`/`EventLog` and `persistence` seams with `manualClock`; add no new test seams and do not widen scope).
