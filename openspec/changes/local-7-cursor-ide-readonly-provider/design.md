# Design: Cursor IDE read-only session provider

## Context

See `proposal.md` for motivation and scope. `LOCAL-1` introduced the provider-agnostic `SessionProvider` contract (`factory/scripts/monitor-types.ts`), localhost HTTP server (`factory/scripts/monitor-server.ts`), and compact dashboard (`factory/scripts/monitor-ui.ts`). `LOCAL-2` adds per-agent `Kill` and filter-aware `Kill All` controls driven by `session.capabilities.canKill` and optional `provider.stopSession`.

Cursor IDE stores composer chat state in SQLite `state.vscdb` files under platform-specific `globalStorage` and `workspaceStorage` folders. Cursor may hold an open WAL-mode connection to those files while the monitor refreshes every 3 seconds.

## Goals / Non-Goals

**Goals:**
- Discover Cursor IDE `state.vscdb` files across macOS, Linux, and Windows, with deterministic env and option overrides for testing.
- Read active and idle composer sessions with bounded I/O. Write zero bytes and create zero `-wal` or `-shm` sidecar files in Cursor storage.
- Report honest read-only metadata: `provider: "cursor-ide"`, `runtime: "ide"`, `tokens: { available: false, reason }`, and `capabilities: { canKill: false, killReason: "Cursor IDE sessions are read-only" }`.
- Degrade cleanly across missing (`absent`), partially locked or corrupt (`degraded`), and wholly unreadable (`failed`) database states.
- Preserve a strict boundary with `LOCAL-2` so per-agent `Kill` stays disabled and `Kill All` skips Cursor IDE sessions.

**Non-Goals:**
- Stopping individual Cursor IDE composer chats or sending signals to the Cursor IDE process.
- Inferring or fabricating token counts from undocumented Cursor telemetry tables.
- Modifying, checkpointing, or vacuuming any file inside Cursor's storage directory.

## Architecture

This change adds one provider module and extends three existing monitor modules under `factory/scripts/`:

1. `factory/scripts/monitor-types.ts`
   - Extend `SessionRuntime` from `["local", "cloud"]` to `["local", "cloud", "ide"]`.
   - Extend `ProviderMode` from `["available", "absent", "failed"]` to `["available", "degraded", "absent", "failed"]`.
   - Update `SessionProvider["listSessions"]` return `mode` union to include `"degraded"`.
   - Keep `sanitizeMessage`, `aggregateSessions`, and `filterSessions` unchanged in behavior so `degraded` messages sanitize and flow into `MonitorSnapshot.providers`.

2. `factory/scripts/monitor-ui.ts`
   - Add `<option value="ide">ide</option>` to `#filter-runtime`.
   - Keep `renderNotices` treating `"degraded"` as an amber non-blocking notice (`.notice`) and `"failed"` as a red notice (`.notice.failed`).

3. `factory/scripts/monitor-server.ts`
   - Register `createCursorIdeProvider()` in the default `providers` list alongside `createDeliveryWorkerProvider(...)` when `options.providers` is omitted.
   - `GET /api/sessions?runtime=ide` validates automatically against the extended `SessionRuntime` schema.

4. `factory/scripts/cursor-ide-provider.ts` (new)
   - Export constants:
     - `CURSOR_IDE_KILL_REASON = "Cursor IDE sessions are read-only"`
     - `CURSOR_IDE_STOP_MESSAGE = "Cursor IDE sessions are read-only and cannot be stopped"`
     - `CURSOR_IDE_TOKEN_REASON = "Cursor IDE state.vscdb does not expose per-session token counts"`
   - Export `refuseCursorIdeStop(): Promise<{ ok: false; message: string }>` returning `{ ok: false, message: CURSOR_IDE_STOP_MESSAGE }`.
   - Export `resolveCursorStoragePaths(options)` to locate candidate `state.vscdb` files:
     - Precedence: explicit `options.dbPaths`, then `options.storageRoot`, then `env.CURSOR_IDE_USER_DIR`, then platform defaults.
     - macOS (`darwin`): `<homeDir>/Library/Application Support/Cursor/User`.
     - Linux (`linux`): `<env.XDG_CONFIG_HOME || join(homeDir, ".config")>/Cursor/User`.
     - Windows (`win32`): `<env.APPDATA || join(homeDir, "AppData", "Roaming")>/Cursor/User`.
     - Under `<userDir>`, collect `<userDir>/globalStorage/state.vscdb` and up to `maxWorkspaceDbs` (default `64`) files matching `<userDir>/workspaceStorage/<hash>/state.vscdb`, ordered by modification time descending.
     - Skip symlinks and non-regular files with `lstatSync`.
   - Export `createCursorIdeProvider(options): SessionProvider` with `id: "cursor-ide"` and no `stopSession` property.
   - **Zero-write read-only SQLite access:**
     - Read the first 100 bytes of each candidate file before calling `bun:sqlite`. Verify the 16-byte magic header `"SQLite format 3\0"` and inspect bytes 18 and 19 (read and write format versions). Reject non-SQLite files as corrupt immediately.
     - If header bytes 18 and 19 equal `1, 1` and no companion `-wal` file exists, open the file directly with `new Database(dbPath, { readonly: true })`. Run `PRAGMA busy_timeout = <busyTimeoutMs>` (default `250`, capped at `1000`).
     - If header bytes 18 or 19 equal `2`, or a companion `-wal` file exists, use a bounded temp-snapshot fallback. Use the same fallback when direct open hits `SQLITE_BUSY`, `SQLITE_LOCKED`, `SQLITE_IOERR`, `SQLITE_PROTOCOL`, or `SQLITE_CANTOPEN`.
     - The temp-snapshot fallback first checks file sizes against `maxSnapshotBytes` (default `128 * 1024 * 1024`). It creates a private directory with `mkdtempSync(join(tmpdir(), "cursor-ide-vscdb-"))` and copies `state.vscdb` (plus `-wal` if present). It opens the copy with `{ readonly: true }` and `PRAGMA busy_timeout`, queries rows, closes the handle, and deletes the temp directory in `finally`.
   - **Bounded composer extraction and normalization:**
     - Inspect `sqlite_master` for `ItemTable` and `cursorDiskKV` so missing tables degrade cleanly without SQL errors.
     - From `ItemTable`, read `key = 'composer.composerData'` and parse `allComposers`.
     - From `cursorDiskKV`, read `key LIKE 'composerData:%' LIMIT ?` (default limit `500`) and parse each JSON value.
     - Deduplicate composers across global and workspace databases by `composerId`, keeping the record with the newest `lastUpdatedAt` and preserving non-empty titles and activity fields.
     - Exclude composers with `isArchived === true` or whose `lastUpdatedAt` exceeds `idleWindowMs` (default 2 hours).
     - Classify remaining composers as `"active"` when updated within `activeWindowMs` (default 30 minutes) and not terminal, or `"idle"` otherwise.
     - Normalize every session to:
       - `id`: `"cursor-ide:" + composerId`
       - `provider`: `"cursor-ide"`
       - `runtime`: `"ide"`
       - `startedAt`: ISO string from `createdAt` (fallback `lastUpdatedAt`, then `now.toISOString()`)
       - `durationSeconds`: `Math.max(0, Math.floor((now.getTime() - startedAtMs) / 1000))`
       - `task`: sanitized first non-empty of `name`, `title`, or first line of `text` (fallback `"Cursor IDE chat " + composerId.slice(0, 8)`)
       - `currentActivity`: sanitized `subtitle` or latest conversation summary (fallback `"Updated " + elapsed + " ago"`)
       - `tokens`: `{ available: false, reason: CURSOR_IDE_TOKEN_REASON }`
       - `capabilities`: `{ canKill: false, killReason: CURSOR_IDE_KILL_REASON, hasTokens: false, hasLiveActivity: true }`
     - Cap returned sessions at `maxSessions` (default `100`).
   - **Status mode selection:**
     - Zero discovered `state.vscdb` files -> `{ mode: "absent", sessions: [] }`.
     - At least one readable DB and zero warnings -> `{ mode: "available", sessions }`.
     - At least one readable DB and one or more DB errors -> `{ mode: "degraded", message: sanitizeMessage(warnings.join("; ")), sessions }`.
     - Zero readable DBs and one or more DB errors -> `{ mode: "failed", message: sanitizeMessage(warnings.join("; ")), sessions: [] }`.

## Decisions

### Decision 1: Header-gated direct read-only open with ephemeral temp-snapshot fallback for WAL and locked databases

- **Rationale:** Tests on Bun 1.4.5 show three constraints. First, `bun:sqlite` rejects `file:...?mode=ro&immutable=1` URIs with `SQLITE_CANTOPEN`. Second, opening a WAL-mode database directly creates `-wal` and `-shm` files next to `state.vscdb`, even with `{ readonly: true }`. Third, `Database.deserialize` rejects WAL-mode headers with `SQLITE_CANTOPEN`. Checking the 100-byte SQLite header lets non-WAL files open directly with zero sidecars, while WAL or locked files copy to `os.tmpdir()` under a size cap. This guarantees zero writes inside Cursor's directory and still reads uncheckpointed WAL frames.
- **Alternatives considered:** Direct `new Database(path, { readonly: true })` on all files leaves `-wal` and `-shm` files in Cursor's directory. A `file:?immutable=1` URI fails with `SQLITE_CANTOPEN` in Bun 1.4.5.

### Decision 2: Extend `SessionRuntime` with `"ide"` and `ProviderMode` with `"degraded"`

- **Rationale:** Cursor IDE chats run in a desktop editor, not a CLI subprocess or cloud agent. Partial workspace DB locks also differ from total provider failure. Explicit `"ide"` and `"degraded"` values let operators filter IDE sessions directly. They also surface amber notices when one workspace DB fails while others succeed.
- **Alternatives considered:** Labeling Cursor IDE as `runtime: "local"` hides IDE rows inside CLI filters. Reporting partial errors as `mode: "available"` hides partial read degradation.

### Decision 3: Omit `stopSession` and enforce the `LOCAL-2` read-only boundary

- **Rationale:** `LOCAL-2` uses `session.capabilities.canKill` to disable per-agent `Kill` and exclude rows from `Kill All`, and checks `provider.stopSession` before attempting a stop. Omitting `stopSession` on the Cursor IDE provider ensures defense in depth so no route can stop the IDE process. Exporting `refuseCursorIdeStop()` supplies the canonical refusal message for tests and boundary guards.
- **Alternatives considered:** Implementing a no-op `stopSession` that signals a child process or closes editor sockets (rejected because out of scope and unsafe for active IDE work).

## Risks / Trade-offs

- **Large `globalStorage/state.vscdb` files in WAL mode:** Cap temp-snapshot copies with `maxSnapshotBytes` (default 128 MiB). Degrade with a clear warning instead of exhausting disk or memory.
- **Cursor internal schema drift across IDE versions:** Guard table lookups with `sqlite_master` and parse JSON per row. Skip malformed composer entries without failing healthy sessions.
- **Stale temp directories on abrupt process termination:** Clean up temp directories in `finally` blocks and keep each snapshot small and short-lived under `os.tmpdir()`.

## Test seams

Because `continuous-delivery: yes` is active in the run plan, the smallest complete public test seams are selected here:

1. **Path resolution seam (`resolveCursorStoragePaths` in `factory/scripts/cursor-ide-provider.ts`)**
   - *Catches:* Platform path defaults (`darwin`, `linux`, `win32`), `XDG_CONFIG_HOME`, `APPDATA`, `CURSOR_IDE_USER_DIR`, explicit `storageRoot` and `dbPaths` overrides, `maxWorkspaceDbs` cap, and symlink refusal.
   - *Misses:* Real SQLite queries and HTTP transport.
2. **Cursor IDE provider seam (`createCursorIdeProvider` and `refuseCursorIdeStop` in `factory/scripts/cursor-ide-provider.ts`) against real temporary SQLite fixtures**
   - *Catches:* Composer parsing from `ItemTable` and `cursorDiskKV`, deduplication across storages, and archived or stale filtering. Also verifies `provider: "cursor-ide"`, `runtime: "ide"`, `tokens.available: false`, `canKill: false`, and `killReason`. Also checks `stopSession` omission, `absent`, `degraded`, and `failed` modes, sanitized warnings, and zero writes or `-wal` or `-shm` sidecars in Cursor storage.
   - *Misses:* Live Cursor IDE UI schema changes in future releases.
3. **Monitor contract and HTTP server seam (`aggregateSessions` in `factory/scripts/monitor-types.ts` and `startMonitorServer` in `factory/scripts/monitor-server.ts`)**
   - *Catches:* Zod validation of `runtime: "ide"` and `mode: "degraded"`, `GET /api/sessions?runtime=ide` filtering, `GET /` dashboard runtime filter option `"ide"`, and safe aggregation alongside killable providers.
   - *Misses:* Real browser DOM click testing of `LOCAL-2` dialogs.

## Rejected alternatives

- **Polling OS process tables (`ps` / `tasklist`) to detect Cursor IDE chats:** Rejected because OS processes expose only the main Electron editor PID, not individual composer titles, start times, or latest chat activity.
- **Opening WAL-mode `state.vscdb` directly without temp snapshots:** Rejected because Bun 1.4.5 creates `-wal` and `-shm` files in Cursor's storage directory even under `{ readonly: true }`.
- **Adding a native SQLite npm dependency such as `better-sqlite3`:** Rejected because `bun:sqlite` is built into Bun and avoids native addon compilation across macOS, Linux, and Windows.
