# Operator Decisions

## Decision 1: Step 5a Test Seam Approval

**Stage:** `/draft` (Step 5a — Test seam decision for `LOCAL-1`)

**Question:** Approve the proposed test seams before authoring the OpenSpec artifacts?

Proposed seams (2 existing public seams, zero new test seams, existing `manualClock` fake for deterministic timestamps):
1. `Board` public API (`src/board.ts` via `makeBoard`/`new Board` + `board.events` from `src/events.ts`) — proves blocker management, cycle refusal (`DependencyCycleError`), done-column guard (`BlockedTaskError` before `WipLimitError`), `deleteTask` unblocking, `nextActionable()` ordering, and `dependency.added` / `dependency.removed` events. Misses persistence format, migration, and document validation.
2. Persistence public API (`src/persistence.ts`: `SCHEMA_VERSION`, `toDocument`, `serializeBoard`, `migrateDocument`, `fromDocument`, `parseBoard`) — proves schema v2 output with `blockedBy`, non-mutating v1/v2 `migrateDocument`, `UnsupportedSchemaVersionError` and `PersistenceError` rejection rules, event-free loading, and bypassing the done-column rule on load. Misses live board mutation and event emission during dependency edits.

**Answer:** Approved. These are the two existing highest stable public seams in the library, they provide complete coverage of every acceptance criterion and numbered rule without adding test-only hooks or widening scope, and the rejected alternatives (testing private helpers directly, or testing only JSON strings without `migrateDocument`/`fromDocument`) are documented in `design.md`.
