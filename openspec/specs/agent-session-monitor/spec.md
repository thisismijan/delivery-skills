# agent-session-monitor

## Purpose

Provide a provider-agnostic localhost web monitor bound strictly to `127.0.0.1` that aggregates live agent sessions from registered session providers (delivery workers, Cursor Cloud Agents, local Claude Code, local Codex CLI, local Cursor CLI, and read-only Cursor IDE), supports confirmed per-session `Kill` and filtered `Kill All` controls where permitted, and never mutates `.delivery/` run ledgers, journals, or resume packets.

## Requirements

### Requirement: Provider-agnostic session aggregation and status isolation
The monitor SHALL aggregate sessions from registered session providers into a normalized snapshot containing each provider's status (`available`, `degraded`, `absent`, or `failed`), an optional message, and normalized session rows with provider, runtime (`local`, `cloud`, `ide`, or `desktop`), status (`active`, `idle`, or `finished`), start time, duration, task, activity, token usage (or `Unavailable` with reason), optional delivery metadata, and capability flags (`canKill`, `hasTokens`, `hasLiveActivity`).

#### Scenario: Healthy and unhealthy providers aggregate together
- **GIVEN** two registered session providers where one returns active sessions with status `available` and the second returns `absent` or `failed` with an error message
- **WHEN** the monitor aggregates a snapshot
- **THEN** the snapshot includes all sessions from the healthy provider and records the unhealthy provider's status and message without failing the snapshot

#### Scenario: Provider throwing an unexpected error degrades safely
- **GIVEN** a registered session provider whose list call rejects with an unexpected runtime error
- **WHEN** the monitor aggregates a snapshot
- **THEN** the aggregator catches the error, marks that provider as `failed` with a sanitized message, and still returns sessions from every other provider

### Requirement: Delivery worker session provider
The monitor SHALL read `.delivery/` worker sessions from the resolved state root (`DELIVERY_STATE_ROOT` or `<repoRoot>/.delivery`) without modifying run ledgers, journals, or resume packets. It SHALL surface active, idle, and reconciled `finishedAt` workers, isolate malformed runs, fail closed on sandbox checks, avoid double-counting per-run tokens across multiple workers, and handle unrelated invalid environment settings safely.

#### Scenario: Active, idle, and reconciled finished workers render with accurate fields
- **GIVEN** a state root with a run ledger whose Keys table includes a title containing an escaped pipe (`\|`) and a `dispatch.json` containing active, idle, and reconciled `finishedAt` workers
- **WHEN** the delivery worker provider lists sessions
- **THEN** active, idle, and finished workers all appear with provider `delivery`, runtime `local`, accurate elapsed duration (computed from `finishedAt` when finished), unescaped task titles, and journal activity

#### Scenario: Per-run token spend does not double-count across multiple workers
- **GIVEN** a run with a token-unit `.spend.json` record and two workers in `dispatch.json`, plus a second single-worker run with a token-unit `.spend.json` record
- **WHEN** the delivery worker provider lists sessions
- **THEN** the single-worker run reports its token count on the worker row while each worker in the multi-worker run reports `Unavailable` for per-worker tokens (carrying the run total in delivery metadata only) so aggregate session totals never double-count

#### Scenario: Malformed run files degrade per-run without hiding healthy runs
- **GIVEN** a state root containing one healthy run and a second run with a malformed `dispatch.json` or malformed `.spend.json`
- **WHEN** the delivery worker provider lists sessions
- **THEN** the healthy run's workers still appear and the provider status carries a sanitized warning naming the skipped run

#### Scenario: Sandbox capability fails closed when sandbox config is absent or invalid
- **GIVEN** a repository with a missing or malformed `.delivery/sandbox.json`, or a finished worker
- **WHEN** the delivery worker provider computes capabilities
- **THEN** `canKill` is `false` with a plain `killReason`, and `canKill` is `true` only for active or idle workers when `.delivery/sandbox.json` parses validly

#### Scenario: Shared state root and unrelated invalid environment variables work cleanly
- **GIVEN** `DELIVERY_STATE_ROOT` points to a shared state directory outside `<repoRoot>/.delivery` while an unrelated environment variable such as `REVIEW_TIMEZONE` is invalid
- **WHEN** the delivery worker provider lists sessions
- **THEN** it reads workers from `DELIVERY_STATE_ROOT` and falls back to the default 20-minute idle threshold instead of failing

#### Scenario: Missing workers directory reports absent or empty cleanly
- **GIVEN** a repository state root with no `.delivery/` directory or an empty `.delivery/workers/` directory
- **WHEN** the delivery worker provider lists sessions
- **THEN** the provider reports `absent` when the state root does not exist or `available` with an empty session list when no workers exist, without throwing

#### Scenario: Reading delivery state never mutates ledgers or resume packets
- **GIVEN** existing `.delivery/runs/<run-id>.md` ledgers, worker journals, and `.delivery/packets/` resume packets
- **WHEN** the delivery worker provider and monitor server refresh
- **THEN** no file under `.delivery/runs/`, `.delivery/workers/`, or `.delivery/packets/` is created, modified, or deleted

### Requirement: Localhost-only HTTP server and compact dashboard UI
The monitor SHALL serve a JSON snapshot API (`GET /api/sessions`) and a compact HTML dashboard (`GET /`) bound strictly to `127.0.0.1`, enforcing loopback `Host` header validation to block DNS rebinding, supporting filtering by provider, runtime, and delivery run, placing the `Cards | Timeline` view switch (`#view-cards`, `#view-timeline`) inside `#panel-sessions` rather than the top header bar, rendering clean session cards without raw camelCase `.cap` capability badges (`canKill`, `hasTokens`, `hasLiveActivity`) while surfacing killability via the `Kill` button state/tooltip and token usage or `Unavailable` via the token tag, and displaying non-blocking provider status notices alongside clickable `.provider-chip` filter pills (`<button type="button">` with `aria-pressed`, active visual styling synced with `#filter-provider`, and plain-text `title` tooltips summarizing provider mode and status details) in `#provider-strip`.

#### Scenario: Operator loads dashboard and JSON snapshot on 127.0.0.1
- **GIVEN** the monitor server is started on `127.0.0.1` against a repository state root with delivery workers
- **WHEN** an HTTP client requests `GET /` and `GET /api/sessions` with a loopback `Host` header
- **THEN** `GET /` returns HTML containing the dashboard layout, filter controls, `#panel-sessions`-scoped `Cards | Timeline` controls, clickable `#provider-strip` pills, no raw `.cap` capability chips (`canKill`, `hasTokens`, `hasLiveActivity`), and strict CSP headers, and `GET /api/sessions` returns valid JSON matching the normalized snapshot schema

#### Scenario: Query filtering narrows API session rows without dropping provider status
- **GIVEN** normalized sessions exist across multiple providers or delivery runs
- **WHEN** an HTTP client requests `GET /api/sessions?provider=delivery&runId=<run-id>`
- **THEN** the JSON response returns only sessions matching the requested filters while preserving the top-level provider status list

#### Scenario: Non-loopback host binding and DNS-rebinding Host headers are refused
- **GIVEN** a caller attempts to bind the server to a non-`127.0.0.1` host (including `localhost` or `0.0.0.0`), or sends an HTTP request whose `Host` header is not `127.0.0.1` or `127.0.0.1:<port>`
- **WHEN** startup validates the bind host or the server handles the request
- **THEN** non-`127.0.0.1` startup throws an error failing closed, and requests with a non-`127.0.0.1` `Host` header receive HTTP `403`

### Requirement: Delivery worker stop
The delivery provider SHALL implement `stopSession` for ids shaped `delivery:<runId>:<key>`. It SHALL validate the run id, require a valid sandbox config and an active or idle worker, stop only that worker's sandbox through an injectable stop function, fail closed otherwise, and never write under `.delivery/runs/`, `workers/`, or `packets/`.

#### Scenario: Kill stops only the chosen sandbox worker
- **GIVEN** two killable workers in one run and a valid sandbox config
- **WHEN** `stopSession` is called for one of them
- **THEN** the stop function is called once with that run id and key, the other worker is untouched, and no file under `.delivery/` changes

#### Scenario: Unsafe or unkillable ids are refused
- **GIVEN** a malformed id, an unsafe run id, an unknown worker, a finished worker, or a missing sandbox config
- **WHEN** `stopSession` is called
- **THEN** it returns `ok: false` with a plain message and the stop function is never called

### Requirement: Kill endpoints
The server SHALL expose `POST /api/sessions/:id/kill` (id URL-decoded) and `POST /api/sessions/kill-all` with body `{ targetIds }`. Every `POST` SHALL require `Content-Type: application/json` (415 otherwise) and reject a non-loopback `Origin` with 403. Unknown ids return 404 and `canKill: false` ids return 200 with `status: "skipped"`. Kill All stops only the confirmed ids, never re-queried ones.

#### Scenario: Single kill stops one session
- **GIVEN** a killable session and a read-only session
- **WHEN** a client posts to `/api/sessions/<id>/kill` for the killable one, then for the read-only one, then for an unknown id
- **THEN** the responses are `status: "stopped"`, `status: "skipped"` (HTTP 200, `stopSession` not called), and HTTP 404, and only the first provider stop call happened

#### Scenario: Kill All stops only confirmed targets
- **GIVEN** a confirmed `targetIds` list and a new killable session that started after the dialog opened
- **WHEN** the client posts the list to `/api/sessions/kill-all`
- **THEN** only listed ids are stopped, the new session is untouched, and the response reports `stopped`, `skipped`, `failed`, and per-id `results`

#### Scenario: Skipped and failed outcomes are counted
- **GIVEN** targets that are missing, read-only, stop with `ok: false`, or throw with control characters in the message
- **WHEN** Kill All runs
- **THEN** missing and read-only ids count as `skipped`, the others as `failed` with a sanitized message, duplicates count once, and an invalid body returns 400

#### Scenario: Cross-origin and wrong content type are refused
- **GIVEN** a `POST` with a non-loopback `Origin`, a non-loopback `Host`, or a non-JSON `Content-Type`
- **WHEN** the server handles it
- **THEN** it responds 403 or 415 and no provider stop is called

### Requirement: Kill controls in the dashboard
The dashboard SHALL show a `Kill` button per card, disabled with `killReason` as tooltip when `canKill` is false, and a header `Kill All` button disabled when the active filter matches no killable session. Each opens a confirmation dialog: the card dialog names the session id and task, and the Kill All dialog shows the filter, the exact target ids, and the read-only skip count. Results show as a banner. The UI SHALL use `textContent` only.

#### Scenario: Kill All dialog lists filter and exact targets
- **GIVEN** filtered sessions including read-only rows
- **WHEN** the operator clicks `Kill All`
- **THEN** the dialog lists the active filter, the exact killable ids, and the skipped read-only count before anything is stopped, and confirming posts exactly those ids

#### Scenario: Dashboard script never uses innerHTML
- **GIVEN** the rendered dashboard HTML
- **WHEN** its inline script is inspected
- **THEN** it contains no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`, and builds the dialog and banner with `createElement` and `textContent`

### Requirement: Cursor Cloud Agents session provider
The monitor SHALL list Cloud Agents from the Cursor API when `CURSOR_API_KEY` is set, as `cursor-cloud` sessions with runtime `cloud`, duration, task, activity, and tokens or `Unavailable`. It SHALL follow `nextCursor` pages up to a bound and report `absent` without a network call when the key is unset.

#### Scenario: Active and finished Cloud Agents are listed with tokens
- **GIVEN** a valid `CURSOR_API_KEY` and an API returning running and finished agents, one with token counts
- **WHEN** the provider lists sessions
- **THEN** each agent has runtime `cloud`, mapped status, duration, task, and activity, and token counts are reported where present

#### Scenario: Token usage degrades on feature_unavailable
- **GIVEN** the token usage lookup returns `403` with `feature_unavailable`
- **WHEN** the provider lists sessions
- **THEN** the provider stays `available` and tokens show `Unavailable` with a plan reason

#### Scenario: Pagination is followed within a bound
- **GIVEN** the agent list returns a `nextCursor`, then further pages, one repeating a cursor
- **WHEN** the provider lists sessions
- **THEN** agents from later pages are included and paging stops on a repeated cursor or after five pages

#### Scenario: Slow usage endpoint is bounded by one shared deadline
- **GIVEN** the usage endpoint never answers for several running agents, and finished agents exist
- **WHEN** the provider lists sessions
- **THEN** usage is looked up concurrently only for active or idle agents under one shared deadline, then falls back to `Unavailable` tokens without failing or stalling

#### Scenario: Missing key reports absent
- **GIVEN** `CURSOR_API_KEY` is unset or blank
- **WHEN** the provider lists sessions
- **THEN** it returns `absent` with no sessions and makes no network call

### Requirement: Cloud Agents failures and stop never leak credentials
The provider SHALL report `failed` on `401`, `403`, or network errors from the agent list, and SHALL support remote stop via `stopSession`. No returned message or session field SHALL contain `CURSOR_API_KEY` or its Basic auth encoding.

#### Scenario: Auth or network failure reports failed without the key
- **GIVEN** the agent list returns `401` or the request throws an error containing the key
- **WHEN** the provider lists sessions
- **THEN** it returns `failed` with an empty session list and a sanitized message free of the key and its base64 form

#### Scenario: Stop boundary with the monitor UI
- **GIVEN** the Cursor Cloud provider implements `stopSession`
- **WHEN** the monitor is used
- **THEN** HTTP stop routes and UI `Kill` / `Kill All` controls invoke `stopSession` without the provider owning HTTP or UI controls

#### Scenario: Remote stop succeeds or fails cleanly
- **GIVEN** a `cursor-cloud:<agentId>` session id
- **WHEN** `stopSession` posts to the stop endpoint and the API answers `2xx` or an error
- **THEN** it returns `ok: true` or `ok: false` with a credential-scrubbed message

### Requirement: Claude Code live session listing
The Claude Code provider SHALL read `<claudeDir>/sessions/*.json`, list only sessions whose PID is alive, and report duration, assigned task, live activity, and token usage parsed from the project transcript. It SHALL report `absent` when the Claude directory does not exist.

#### Scenario: Live session shows duration, task, activity, and tokens
- **GIVEN** a session file with a live PID and a project transcript with a user prompt and assistant tool use
- **WHEN** the provider lists sessions
- **THEN** one active local `claude-code` session shows its duration, task, latest activity, and token usage

#### Scenario: Stale session file with a dead PID stays hidden
- **GIVEN** a session file whose PID is not alive
- **WHEN** the provider lists sessions
- **THEN** that session is absent from the list

#### Scenario: Missing Claude directory reports absent
- **GIVEN** the Claude directory does not exist
- **WHEN** the provider lists sessions
- **THEN** it returns mode `absent` with no sessions

### Requirement: Deduplicated transcript token usage
The provider SHALL count assistant token usage once per `message.id`, keeping the highest usage entry, across the main transcript and subagent transcripts, and SHALL tolerate malformed or partial JSONL lines and malformed session files without failing.

#### Scenario: Streaming duplicates and subagents are counted once
- **GIVEN** a transcript repeating one `message.id` with growing usage plus a subagent transcript
- **WHEN** the provider lists sessions
- **THEN** totals use the final usage per unique `message.id` summed with the subagent usage, with no double counting

#### Scenario: Malformed files are isolated
- **GIVEN** a malformed session file and a transcript with a malformed trailing line
- **WHEN** the provider lists sessions
- **THEN** healthy sessions still list and the status message carries a sanitized warning

### Requirement: Read-only delivery linkage
The provider SHALL attach `.delivery/` run and key metadata to a session when its working directory matches a delivery worker in `<stateRoot>/workers/`, without creating, modifying, or deleting any file under the state root.

#### Scenario: Delivery worktree session links to its run
- **GIVEN** a session whose cwd is a worktree named for a worker key in a dispatched run
- **WHEN** the provider lists sessions
- **THEN** the session carries the run id and key and state-root files are unchanged

### Requirement: Stop a local Claude Code session
The provider SHALL stop a session by id `claude-code:<sessionId>` only when its recorded PID is a positive integer and alive, by stopping the local process tree, and SHALL refuse dead, invalid, or unknown sessions without signalling anything.

#### Scenario: Stopping a live session stops its process tree
- **GIVEN** a listed live session
- **WHEN** the operator stops it
- **THEN** the process tree killer is called with the session PID and the result is reported

#### Scenario: Dead or unknown sessions are refused
- **GIVEN** a stale session, an invalid PID, or an unknown session id
- **WHEN** the operator stops it
- **THEN** the result is not ok, and no process is signalled

### Requirement: Codex CLI live session reporting
The `codex-cli` provider SHALL list a rollout log under `<codexDir>/sessions` as a local session only when a live `codex` process matches it. It SHALL report duration, assigned task, live activity, and token totals that never decrease across context compactions.

#### Scenario: Live codex process shows task, activity, and monotonic tokens across compaction
- **GIVEN** a live `codex` process whose working directory matches a rollout log whose token counter drops after a compaction
- **WHEN** the provider lists sessions
- **THEN** the session shows duration, first user prompt, latest activity, and totals that never fall below the pre-compaction total

#### Scenario: Process matched by session id in its arguments
- **GIVEN** two rollout logs in one directory and a live `codex resume <session-id>` process naming the older log
- **WHEN** the provider lists sessions
- **THEN** only the named log is listed

### Requirement: Unlinked rollout logs are never active
A rollout log with no matching live `codex` process SHALL NOT appear as an active or killable session. A `cwd` match SHALL NOT claim a log last updated before the process started (2 s skew allowed), and utility subcommands such as `login` and `mcp-server` are not sessions.

#### Scenario: Process started after an old rollout does not claim it
- **GIVEN** a finished rollout log and a live `codex` process in the same directory that started after the log was last updated
- **WHEN** the provider lists sessions
- **THEN** the old log is not listed and cannot be stopped

#### Scenario: Older rollout without a live process is excluded
- **GIVEN** a rollout log and no live `codex` process matching it
- **WHEN** the provider lists sessions
- **THEN** the log is not listed and no session has `canKill` true

### Requirement: Codex CLI session stop
`stopSession` SHALL accept `codex-cli:<sessionId>`, require a live matched process, stop its process tree, and return `{ ok, message }`. It SHALL refuse unknown or dead sessions. The HTTP stop routes and the `Kill` and `Kill All` UI controls invoke `stopSession`.

#### Scenario: Stopping a live session stops its process tree
- **GIVEN** a live matched Codex session
- **WHEN** the operator stops `codex-cli:<sessionId>`
- **THEN** the process tree of the matched pid is stopped and the result is returned

#### Scenario: Unknown or dead session is refused
- **GIVEN** an id that is malformed, unknown, or whose process has exited
- **WHEN** the operator stops it
- **THEN** the result is not ok and no process is killed

### Requirement: Cheap repeated refreshes
Across refreshes the provider SHALL NOT re-read unchanged rollout logs. It SHALL cache log heads by path, mtime, and size, and parse only appended bytes of matched logs, keeping token totals monotonic.

#### Scenario: Unchanged logs are not re-read and appended bytes are parsed incrementally
- **GIVEN** a matched rollout log already listed once
- **WHEN** it is listed again unchanged, and then after new events are appended
- **THEN** the unchanged refresh reuses cached state and the later refresh reflects only the appended events

### Requirement: Degraded and read-only operation
The provider SHALL report `absent` when the Codex directory is missing, skip malformed log lines, and only read `.delivery/` data. It SHALL link a session to a delivery worker when the working directory names that worker key.

#### Scenario: Missing codex directory is absent
- **GIVEN** a Codex directory that does not exist
- **WHEN** the provider lists sessions
- **THEN** it reports `absent` with no sessions

#### Scenario: Malformed log lines degrade safely
- **GIVEN** a rollout log with malformed JSON lines among valid events
- **WHEN** the provider lists sessions
- **THEN** valid events still produce the session and the malformed lines are skipped

#### Scenario: Delivery linkage is read-only
- **GIVEN** a live session whose working directory names a delivery worker key
- **WHEN** the provider lists sessions
- **THEN** the session carries delivery run and key metadata and no file under the state root changes

### Requirement: Local Cursor CLI session discovery and read-only store inspection
The monitor SHALL include a `cursor-cli` `SessionProvider` in `defaultProviders()` that detects live local `agent` and `cursor-agent` session processes, excludes utility subcommands, reads `~/.cursor/chats/` SQLite `store.db` and `~/.cursor/projects/` transcripts strictly read-only with bounded caching, reports duration, task, activity, tokens or `Unavailable`, and links `.delivery/` metadata without mutating files.

#### Scenario: Live Cursor CLI session with store.db and transcript renders normalized metrics
- **GIVEN** a live local `agent` or `cursor-agent` session process with matching read-only `store.db` or transcript data under `~/.cursor/`
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** it returns `provider: "cursor-cli"`, `runtime: "local"`, elapsed duration, assigned task, live activity, and recorded token usage (or `Unavailable` with a reason when absent), without modifying any file under `~/.cursor/`

#### Scenario: Utility subcommands and unrelated agent binaries are excluded
- **GIVEN** running processes for `agent login`, `cursor-agent status`, `agent mcp`, `agent about`, `agent --version`, `agent --help`, and `ssh-agent`
- **WHEN** the `cursor-cli` provider classifies running processes
- **THEN** none of those processes are reported as live Cursor CLI sessions

#### Scenario: Whole-token ID matching and newest-first cwd fallback prevent session misattribution
- **GIVEN** live Cursor CLI processes where one passes a chat ID on the command line, two concurrent processes share a working directory, and an older stale store predates a new process start time by more than 2 seconds
- **WHEN** the `cursor-cli` provider matches processes to local stores
- **THEN** the explicit ID matches by whole token first, concurrent same-cwd processes claim distinct stores deterministically newest-first, and no new process claims a stale store older than `startedAtMs - 2000`

#### Scenario: Read-only delivery linkage enriches matching sessions without mutating delivery state
- **GIVEN** a live local Cursor CLI session running in a worktree or command referencing a worker key in `.delivery/workers/<run-id>/dispatch.json` with a run ledger and spend file
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** the session includes `delivery` metadata (`runId`, `key`, optional `mr`, `sandboxed: false`, optional `runTokens`) and no file under `.delivery/` is created, modified, or deleted

#### Scenario: Corrupt stores and malformed transcripts degrade safely with sanitized warnings
- **GIVEN** a live Cursor CLI session alongside a corrupt SQLite `store.db` or malformed JSONL transcript file
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** the provider does not throw, still lists live sessions with honest `Unavailable` tokens, and reports a sanitized single-line warning

#### Scenario: Bounded metadata cache avoids re-reading unchanged files across polls
- **GIVEN** unchanged `store.db` and transcript files across repeated 3-second refreshes
- **WHEN** the `cursor-cli` provider refreshes twice without file changes and then after a file update
- **THEN** unchanged files are served from the bounded `(path, mtimeMs, size)` cache on the second poll and re-parsed only after their mtime or size changes

#### Scenario: Missing installation or idle host reports absent or empty cleanly
- **GIVEN** no local Cursor CLI binary, `~/.cursor/chats`, `~/.cursor/projects`, or live Cursor CLI process exists, or Cursor CLI is installed with zero live processes
- **WHEN** the `cursor-cli` provider refreshes
- **THEN** it reports `mode: "absent"` when uninstalled or `mode: "available"` with an empty session list when installed with no active sessions, without throwing or creating files

### Requirement: Safe local Cursor CLI process-tree termination
The `cursor-cli` provider SHALL implement `SessionProvider.stopSession(id)` (consumed by the HTTP stop routes and UI `Kill` and `Kill All` controls) to stop a verified active Cursor CLI session's process tree via `SIGTERM`, bounded wait, and `SIGKILL` escalation while refusing unsafe IDs, invalid PIDs, self-PIDs, ancestors of the monitor, and shared monitor process groups without signalling.

#### Scenario: Stopping an active Cursor CLI session terminates its process tree
- **GIVEN** an active local Cursor CLI session process that has spawned a background child process
- **WHEN** `stopSession` or `defaultKillProcessTree` stops the session PID
- **THEN** both the parent process and its descendant child process terminate and the call returns a structured `{ ok: true, message }` result

#### Scenario: Unsafe IDs, invalid PIDs, self-PID, and monitor ancestors are refused without signalling
- **GIVEN** a stop request with a path-traversal ID, foreign prefix, `pid <= 1`, `pid === process.pid`, an ancestor of `process.pid`, or a process sharing the monitor's `pgid === pid`
- **WHEN** `stopSession` or `defaultKillProcessTree` validates the target
- **THEN** it refuses immediately with `{ ok: false, message }` without sending any signal, and `listSessions` marks `pid === process.pid` with `canKill: false`

### Requirement: Cursor IDE composer session discovery across platforms
The monitor SHALL discover Cursor IDE `state.vscdb` files across `globalStorage` and `workspaceStorage` using macOS, Linux, and Windows defaults or explicit path and environment overrides. It SHALL parse recently updated, non-archived composer sessions with duration, task title, latest activity, `provider: "cursor-ide"`, and `runtime: "ide"`.

#### Scenario: Recently updated composer sessions appear with accurate fields
- **GIVEN** `state.vscdb` holds recently updated composer sessions across global and workspace storage alongside an archived or stale composer
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** each active or idle IDE session reports `provider: "cursor-ide"`, `runtime: "ide"`, elapsed duration, task title, and latest activity, while archived and stale composers are excluded

#### Scenario: Cross-platform storage paths and explicit overrides resolve cleanly
- **GIVEN** macOS, Linux, or Windows platform environment inputs, or explicit `CURSOR_IDE_USER_DIR` and `dbPaths` overrides
- **WHEN** the Cursor IDE provider resolves candidate `state.vscdb` files
- **THEN** it resolves the expected `globalStorage` and `workspaceStorage` paths for that platform or override and skips symlinks

### Requirement: Honest read-only capabilities and unavailable token reporting
Every Cursor IDE session SHALL report `tokens: { available: false, reason }` with a plain explanation when per-session tokens are absent (never zero), `canKill: false`, and `killReason: "Cursor IDE sessions are read-only"`. The monitor SHALL accept `runtime: "ide"` in snapshots and API runtime filtering.

#### Scenario: Cursor IDE sessions report unavailable tokens and non-killable capabilities
- **GIVEN** `state.vscdb` holds an active Cursor IDE composer session without per-session token counts
- **WHEN** the monitor aggregates a snapshot and serves `GET /api/sessions?runtime=ide`
- **THEN** the session reports `tokens.available: false` with a non-empty reason, `capabilities.hasTokens: false`, `capabilities.canKill: false`, and `capabilities.killReason: "Cursor IDE sessions are read-only"`

### Requirement: Safe stop boundary with Kill and Kill All controls
The Cursor IDE provider SHALL omit `stopSession`, and any refusal helper SHALL return `{ ok: false, message: "Cursor IDE sessions are read-only and cannot be stopped" }`. At the stop boundary, per-agent `Kill` MUST stay disabled and `Kill All` MUST skip `canKill: false` Cursor IDE rows without touching the IDE process.

#### Scenario: Cursor IDE sessions stay non-killable at the Kill and Kill All boundary
- **GIVEN** a Cursor IDE session appears in a monitor snapshot alongside killable sessions
- **WHEN** an operator or stop flow inspects capabilities and selects `Kill All` targets
- **THEN** the Cursor IDE provider omits `stopSession`, per-agent `Kill` stays disabled because `canKill` is `false`, `Kill All` skips the Cursor IDE row without touching the IDE process, and the refusal helper returns `{ ok: false, message: "Cursor IDE sessions are read-only and cannot be stopped" }`

### Requirement: Bounded zero-write read-only SQLite access and clean degradation
The Cursor IDE provider SHALL read `state.vscdb` with strict read-only bounds and a short `PRAGMA busy_timeout`, copying WAL-mode or locked databases to an ephemeral temp snapshot so zero bytes or WAL/SHM files write to Cursor's directory. Missing files SHALL report `absent`; locked or corrupt databases SHALL report `degraded` or `failed` with a sanitized single-line warning.

#### Scenario: Missing state.vscdb reports absent cleanly
- **GIVEN** the resolved Cursor storage directory or `state.vscdb` files do not exist
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** the provider returns `mode: "absent"` with an empty session list without throwing or creating files

#### Scenario: Locked or corrupt database degrades cleanly without writing to state.vscdb
- **GIVEN** one `state.vscdb` file is corrupt or locked while another is readable, or every discovered `state.vscdb` file is corrupt or locked
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** partial failure returns `mode: "degraded"` with healthy sessions and a sanitized single-line warning, total failure returns `mode: "failed"` with a sanitized single-line warning, and zero bytes or `-wal` or `-shm` files write to Cursor's directory

#### Scenario: Active WAL-mode state.vscdb reads safely without creating sidecar files
- **GIVEN** a WAL-mode `state.vscdb` with recently updated composer rows sits in a Cursor storage directory
- **WHEN** the Cursor IDE provider lists sessions
- **THEN** the provider reads composer rows through a bounded ephemeral temp snapshot, removes the temp directory after reading, and leaves zero modifications or new `-wal` or `-shm` files next to `state.vscdb`
