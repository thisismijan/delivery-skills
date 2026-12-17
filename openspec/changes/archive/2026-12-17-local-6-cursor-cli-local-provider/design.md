# Design: Local Cursor CLI session provider

## Architecture

This change adds one cohesive provider module under `factory/scripts/` and wires it into `defaultProviders()` in `factory/scripts/monitor-server.ts`:

1. `factory/scripts/cursor-cli-provider.ts` (new)
   - Exports `createCursorCliProvider(options?: CursorCliProviderOptions): SessionProvider` with `id: "cursor-cli"`.
   - Exports pure helpers for deterministic testing:
     - `isCursorCliCommand(commandLine: string): CursorCliCommandMatch | null`
     - `matchProcessesToStores(processes, stores): Map<number, ChatStoreRecord>`
     - `parseStoreDbReadOnly(dbPath: string): ParsedStoreData`
     - `parseTranscriptContent(raw: string, format: "jsonl" | "json"): ParsedStoreData`
     - `defaultListProcesses(): Promise<LocalProcessInfo[]>`
     - `defaultKillProcessTree(pid: number, options?: KillProcessTreeOptions): Promise<{ ok: boolean; message: string }>`
   - **Command classification (`isCursorCliCommand`):**
     - Tokenizes the command line (respecting quotes) and skips leading `env` and `KEY=VALUE` assignments.
     - Matches executable basename `agent` or `cursor-agent` (case-insensitive, stripping `.exe`), or `node`/`bun`/`deno`/`tsx` running a `cursor-agent` or `.cursor/` agent script. Does not match unrelated binaries such as `ssh-agent` or `gpg-agent`.
     - Rejects non-session utility invocations: first subcommand in `login`, `logout`, `status`, `whoami`, `mcp`, `about`, `help`, `version`, `update`, `upgrade`, `install`, `uninstall`, `config`, `models`, `ls`, `list`, `doctor`, `init`, or flags `--version`, `-v`, `-V`, `--help`, `-h`.
     - Extracts explicit session or chat ID arguments (`--resume`, `-r`, `--session`, `--session-id`, `--chat`, `--chat-id`, or `resume <id>`) and optional inline prompt text (`-p`, `--print`, or positional prompt).
   - **Read-only store and transcript discovery:**
     - Scans `<cursorHome>/chats/<workspaceHash>/<chatId>/` for `store.db`, `meta.json`, `metadata.json`, `session.json`, `transcript.jsonl`, and `transcript.json`.
     - Scans `<cursorHome>/projects/<projectSlug>/agent-transcripts/` for `<chatId>.jsonl`, `<chatId>.json`, and `<chatId>/*.{jsonl,json}`.
     - Opens SQLite `store.db` exclusively with `new Database(path, { readonly: true })` and `PRAGMA busy_timeout = 250` (and `PRAGMA query_only = ON`), closing the handle in a `finally` block. Never writes WAL, SHM, or journal files and never mutates any file under `~/.cursor/`.
     - Decodes `meta` table entries (hex-encoded JSON or plain JSON), `blobs` rows, or `messages` rows when present. Degrades per file on locked, corrupt, or malformed DBs and malformed JSONL lines with sanitized single-line warnings via `sanitizeMessage`.
     - Maintains a bounded per-provider cache (`MAX_CACHE_ENTRIES = 256`) keyed by file path and validated against `(mtimeMs, size)` (plus companion `-wal` file `(mtimeMs, size)` when present) so 3-second polling avoids re-reading unchanged files.
   - **Process-to-store matching (`matchProcessesToStores`):**
     - Pass 1: Match whole tokens in command args (exact token or `flag=<chatId>`) against discovered `chatId` values, processing newest-first (`startedAtMs` descending, `pid` descending) with 1-to-1 claim tracking.
     - Pass 2: For remaining unmatched processes with a known `cwd`, iterate newest-first (`startedAtMs` descending, `pid` descending) and pick the newest unclaimed store record matching `cwd` (by explicit stored `cwd`, `md5(cwd)` against `workspaceHash`, or normalized project slug against `projectSlug`) whose `mtimeMs >= startedAtMs - 2000`.
     - This skew guard ensures a new process never claims a stale chat from an earlier session, and newest-first ordering ensures concurrent same-cwd sessions do not swap PIDs across refreshes.
   - **Session normalization:**
     - Session ID is `cursor-cli:<pid>:<chatId>` when matched to a safe `chatId` (`/^[A-Za-z0-9._-]{1,128}$/`), otherwise `cursor-cli:<pid>`.
     - `provider` is `"cursor-cli"`, `runtime` is `"local"`.
     - `startedAt` is `new Date(proc.startedAtMs).toISOString()` and `durationSeconds` is `Math.max(0, Math.floor((now.getTime() - proc.startedAtMs) / 1000))`.
     - `status` is `"idle"` when a matched store exists and its `mtimeMs` is at least `idleLimitMinutes` (default `DEFAULT_WORKER_IDLE_MINUTES` = 20) old; otherwise `"active"`.
     - `tokens` reports extracted token usage (`totalTokens`, plus optional `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`) when present, or `{ available: false, reason }` without fabricating zero.
     - `capabilities.canKill` is `false` (with `killReason`) when `pid` is not a safe integer `> 1` or `pid === selfPid`; otherwise `true`.
   - **Read-only `.delivery/` linkage:**
     - When `repoRoot` or `stateRoot` resolves to an existing `.delivery/workers/` directory, scans valid `<runId>` directories (`assertSafeRunId`, skipping symlinks) and reads `dispatch.json`, `<stateRoot>/runs/<runId>.md` (via `parseKeysTable`), and optional `<stateRoot>/runs/<runId>.spend.json` (via `readSpend`).
     - Links a live Cursor CLI session to `{ runId, key, mr?, sandboxed: false, runTokens? }` when its `cwd` (including worktree basename matching a known worker key case-insensitively) or command args match a worker entry. Never writes to `.delivery/`.
   - **Absence and error handling:**
     - Returns `{ mode: "absent", message: "Cursor CLI is not installed locally", sessions: [] }` when no `agent`/`cursor-agent` binary is found on `PATH`, neither `<cursorHome>/chats` nor `<cursorHome>/projects` exists, and no live Cursor CLI processes exist.
     - Returns `{ mode: "available", sessions: [] }` when Cursor CLI is installed or its directories exist but no sessions are active.
     - Returns `{ mode: "failed", message, sessions: [] }` if process enumeration throws.
   - **Process-tree termination (`stopSession` and `defaultKillProcessTree`):**
     - `stopSession(sessionId)` validates the ID against `/^cursor-cli:([1-9]\d*)(?::([A-Za-z0-9._-]{1,128}))?$/`, rejecting path traversal, foreign prefixes, non-integer PIDs, `pid <= 1`, and `pid === selfPid`.
     - Verifies the target PID is currently an active Cursor CLI process before invoking `killProcessTree(pid)` so stale or reused PIDs are not signalled.
     - `defaultKillProcessTree(pid)` inspects `ps -eo pid=,ppid=,pgid=,stat=` and refuses immediately without signalling if `selfPid === pid`, `selfPid` is a descendant of `pid`, or `target.pgid === pid && self.pgid === pid`.
     - Sends `SIGTERM` to the process group `-pid` (only when `target.pgid === pid && self.pgid !== pid`) and all descendant PIDs, polls up to `graceMs` (default 1500 ms, ignoring zombie `Z` processes), then escalates remaining live PIDs to `SIGKILL` and verifies exit.

2. `factory/scripts/monitor-server.ts` (updated)
   - Extracts and exports `defaultProviders({ repoRoot, stateRoot })` returning `[createDeliveryWorkerProvider(...), createCursorCliProvider(...)]`.
   - Calls `defaultProviders` when `options.providers` is omitted in `startMonitorServer`.

## Test seams

1. **Command classification and process-to-store matching seam (`isCursorCliCommand`, `matchProcessesToStores`)**
   - *Catches:* `agent` vs `cursor-agent` detection, exclusion of utility subcommands and unrelated `*-agent` binaries, whole-token ID matching, newest-first `cwd` tie-breaking, and start-time skew guard (`mtimeMs >= startedAtMs - 2000`).
2. **Read-only SQLite and transcript provider seam (`createCursorCliProvider` against temporary `~/.cursor/` and `.delivery/` fixtures)**
   - *Catches:* Real `bun:sqlite` `store.db` reads, JSON/JSONL transcript reads, token extraction and honest `Unavailable` reporting, `.delivery/` linkage, locked/corrupt DB and malformed JSONL degradation with sanitized warnings, bounded `(path, mtimeMs, size)` cache reuse and invalidation, `mode: "absent"` vs empty `available`, and strict read-only preservation of `~/.cursor/` and `.delivery/`.
3. **Process-tree termination seam (`stopSession` safety guards and real-process `defaultKillProcessTree`)**
   - *Catches:* Unsafe ID rejection, `pid <= 1` and `pid === process.pid` refusal, ancestor/shared-pgid refusal without signalling, and real parent + backgrounded grandchild `sleep` termination verifying both PIDs die.
4. **Default server registration seam (`defaultProviders` and `startMonitorServer` in `monitor-server.test.ts`)**
   - *Catches:* `cursor-cli` provider registration in `GET /api/sessions` alongside `delivery`.

## Rejected alternatives

- **Polling Cursor CLI via `agent ls` subprocess on every 3-second refresh:** Rejected because spawning the CLI binary repeatedly adds latency, may mutate local state or check network auth, and cannot map directly to live OS process trees for safe termination.
- **Opening `store.db` without `{ readonly: true }`:** Rejected because default SQLite mode can create files, touch mtimes, or write WAL/SHM sidecars inside `~/.cursor/`.
- **Adding HTTP stop routes or UI buttons in LOCAL-6:** Rejected because `LOCAL-2` owns the HTTP stop endpoints and UI `Kill`/`Kill All` controls; keeping `LOCAL-6` scoped to `SessionProvider.stopSession` avoids merge conflicts across parallel slices.
