# Design: Provider-agnostic agent session monitor core, localhost UI, and delivery worker view

## Architecture

This change adds four cohesive TypeScript modules under `factory/scripts/` (automatically covered by `factory/tsconfig.json`, Biome lint checks, `bun test`, and `install.sh`):

1. `factory/scripts/monitor-types.ts` (new)
   - Zod schemas and TypeScript types for the provider-agnostic contract:
     - `SessionRuntime`: `"local" | "cloud"`
     - `SessionStatus`: `"active" | "idle" | "finished"`
     - `SessionCapabilities`: `{ canKill: boolean; killReason?: string; hasTokens: boolean; hasLiveActivity: boolean }`
     - `SessionTokenUsage`: discriminated union `{ available: true; totalTokens: number; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number } | { available: false; reason: string }`
     - `DeliverySessionMeta`: `{ runId: string; key: string; mr?: string; sandboxed: boolean; runTokens?: number }`
     - `AgentSession`: `{ id: string; provider: string; runtime: SessionRuntime; status: SessionStatus; startedAt: string; durationSeconds: number; task: string; currentActivity: string; tokens: SessionTokenUsage; capabilities: SessionCapabilities; delivery?: DeliverySessionMeta }`
     - `SessionProviderStatus`: `{ provider: string; mode: "available" | "absent" | "failed"; message?: string; sessionCount: number }`
     - `MonitorSnapshot`: `{ generatedAt: string; providers: SessionProviderStatus[]; sessions: AgentSession[] }`
     - `SessionProvider` interface: `{ id: string; listSessions(now: Date): Promise<{ mode: "available" | "absent" | "failed"; message?: string; sessions: AgentSession[] }>; stopSession?(sessionId: string): Promise<{ ok: boolean; message: string }> }`
   - Pure `sanitizeMessage(raw: string): string` replaces ASCII control characters (`[\x00-\x1f\x7f]`, including newlines and tabs) with a single space, collapses runs of whitespace to one space, trims leading and trailing spaces, and caps length at 200 characters (slicing to 197 characters plus `"..."` when longer). If the result is empty, returns `"Unknown error"`.
   - Pure `aggregateSessions(providers: readonly SessionProvider[], now?: Date): Promise<MonitorSnapshot>` executes providers concurrently via `Promise.all`, catches thrown provider errors, sanitizes error messages with `sanitizeMessage`, sorts sessions deterministically (active before idle before finished, then oldest `startedAt` first), and validates output with Zod.
   - Pure `filterSessions(sessions: readonly AgentSession[], filter: { provider?: string; runtime?: SessionRuntime; runId?: string }): AgentSession[]`.

2. `factory/scripts/delivery-worker-provider.ts` (new)
   - Exports `createDeliveryWorkerProvider(options: { repoRoot: string; stateRoot?: string; env?: Record<string, string | undefined>; idleLimitMinutes?: number }): SessionProvider` with `id: "delivery"`.
   - Resolves `stateRoot` via `resolveStateRoot(options.env ?? process.env, options.repoRoot)` from `factory/scripts/improvement-state.ts` when `options.stateRoot` is omitted.
   - Resolves `idleLimitMinutes` safely using `DEFAULT_WORKER_IDLE_MINUTES` (`20`) imported from `factory/scripts/config.ts`: prefers explicit `options.idleLimitMinutes`, then parses positive integer `WORKER_IDLE_MINUTES` from `options.env ?? process.env` (matching `config.ts`'s `WORKER_IDLE_MINUTES` env key), falling back to `DEFAULT_WORKER_IDLE_MINUTES` without calling `loadConfig()`, so unrelated invalid env vars (such as `REVIEW_TIMEZONE` or `BUDGET_MODE`) never break the provider.
   - Exports pure helper `parseKeysTable(markdown: string): Map<string, { title: string; mr?: string; status?: string }>` matching the `## Keys` markdown table layout documented in `skills/delivery/workflows/delivery-ledger.md` and parsed by `factory/scripts/resume-packet.ts` (`| Key | Title | Stage | MR | Blocked by | Status |`). It locates the `## Keys` section, splits each table row on unescaped pipes (`/(?<!\\)\|/`) and unescapes `\|` to `|`, resolves the `Key`, `Title`, `MR`, and `Status` column indices by header name, and omits placeholder MR cells (`""`, `"-"`, `"--"`, `"none"`, `"n/a"`, case-insensitive) while preserving non-empty MR values as written (for example `!12` or `#42`).
   - For each valid `<run-id>` directory under `<stateRoot>/workers/` (checked with `assertSafeRunId` from `factory/scripts/run-spend.ts`, skipping symlinks):
     - Parses `dispatch.json` with `WorkerDispatch.safeParse` from `factory/scripts/worker-watch.ts`. If malformed or unreadable, records a per-run warning formatted with `sanitizeMessage` (`"Skipped run " + runId + ": " + reason`) and continues scanning healthy runs rather than failing the whole provider.
     - Calls `watchWorkers` from `factory/scripts/worker-watch.ts` for live workers (entries without `finishedAt`) to get `lastActivity` and `idleMinutes`.
     - For **every** worker in `dispatch.json` (both live workers and reconciled `finishedAt` workers that `watchWorkers` omits), reads its journal file `<stateRoot>/workers/<run-id>/<KEY>.md` directly via `readFile` (treating `ENOENT` or unreadable file as absent):
       - `hasLiveActivity` is `true` iff the journal file exists and is readable, and `false` otherwise.
       - Extracts `journalStatus` by calling `parseKeysTable` on the journal text and reading the matching `worker.key` row's `status` (falling back to `journalStatus` from `factory/scripts/worker-watch.ts` when the journal has no `## Keys` header), so a title containing `\|` never shifts the status column.
     - Evaluates worker status and duration:
       - Session `id` is `"delivery:" + runId + ":" + worker.key`; `provider` is `"delivery"`; `runtime` is `"local"`; `startedAt` is `worker.dispatchedAt`.
       - For reconciled entries carrying `finishedAt` in `dispatch.json`: `status` is `"finished"`, `durationSeconds` is `Math.max(0, Math.floor((Date.parse(worker.finishedAt) - Date.parse(worker.dispatchedAt)) / 1000))`, and `lastActivity` / `idleMinutes` are not used.
       - For live entries without `finishedAt`: `status` is `"finished"` when `journalStatus` satisfies `isTerminalStatus` from `factory/scripts/worker-watch.ts`, else `"idle"` when `idleMinutes >= idleLimitMinutes`, else `"active"`; `durationSeconds` is `Math.max(0, Math.floor((now.getTime() - Date.parse(worker.dispatchedAt)) / 1000))`.
     - Derives `task` from the matching `Key` row's `title` in `<stateRoot>/runs/<run-id>.md` via `parseKeysTable`, falling back to `worker.key` when the ledger is missing, unparsable, or has no row for `worker.key`. Sets `delivery.mr` from the same row when present.
     - Derives `currentActivity` deterministically:
       - When `status === "finished"`: if `journalStatus` is present, `"Finished (" + journalStatus + ")"`; else if `worker.finishedAt` is present, `"Finished at " + worker.finishedAt`; else `"Finished"`.
       - When `status === "idle"`: if `journalStatus` is present, `journalStatus + " (idle " + idleMinutes + "m)"`; else if `hasLiveActivity`, `"Idle for " + idleMinutes + "m"`; else `"Idle for " + idleMinutes + "m (no journal)"`.
       - When `status === "active"`: if `journalStatus` is present, `journalStatus`; else if `hasLiveActivity`, `"Active (last activity " + lastActivity + ")"`; else `"Waiting for worker journal"`.
     - Reads optional `<stateRoot>/runs/<run-id>.spend.json` via `readSpend` from `factory/scripts/run-spend.ts` inside a per-run `try/catch`:
       - When `readSpend` returns `null`: `tokens` is `{ available: false, reason: "No spend record for this run" }`, `hasTokens: false`.
       - When `readSpend` throws: records a per-run warning `sanitizeMessage("Spend record error for run " + runId + ": " + reason)` and sets `tokens` to `{ available: false, reason: "Run spend record could not be read" }`, `hasTokens: false`.
       - When `record.unit !== "tokens"`: `tokens` is `{ available: false, reason: "Run spend is tracked in " + record.unit + ", not tokens" }`, `hasTokens: false`.
       - When `record.unit === "tokens"` and the run has exactly 1 worker in `dispatch.json`: `tokens` is `{ available: true, totalTokens: record.spent }`, `hasTokens: true`, and `delivery.runTokens` is `record.spent`.
       - When `record.unit === "tokens"` and the run has multiple workers: `tokens` is `{ available: false, reason: "Run token spend is shared across multiple workers" }`, `hasTokens: false`, and `delivery.runTokens` is `record.spent` so the header aggregate never double-counts per-run totals.
     - Validates `.delivery/sandbox.json` read-only with `loadSandbox(options.repoRoot)` from `factory/scripts/sandbox-run.ts` inside `try/catch`. Fails closed (`sandboxed: false`, `canKill: false`) whenever the file is absent (`killReason: "Sandbox is not configured"`), malformed or unreadable (`killReason: "Sandbox configuration is invalid"`), and always sets `canKill: false` for `finished` workers (`killReason: "Worker has already finished"`). Only active or idle workers when `loadSandbox` returns a valid `SandboxConfig` get `sandboxed: true` and `canKill: true`.
   - Returns `mode: "absent"` when the resolved `stateRoot` directory does not exist; returns `mode: "available"` with `sessions: []` when `stateRoot` exists but has no workers; when any run produced a warning, joins warnings with `"; "` and passes the result through `sanitizeMessage` into `message`.
   - Never writes to `.delivery/runs/`, `.delivery/workers/`, or `.delivery/packets/`.

3. `factory/scripts/monitor-ui.ts` (new)
   - Pure `renderMonitorHtml(): string` returning a self-contained compact, figures-first dark glass HTML/CSS/JS dashboard inspired by `ai-cost-monitor`:
     - Header with active session count, aggregate token total across token-reporting sessions (`tokens.available === true` only), last-updated timestamp, manual refresh button, and auto-refresh toggle (default 3s polling of `/api/sessions`).
     - Provider status banners for any `absent`, `failed`, or warning-bearing providers.
     - Filter bar: provider dropdown, runtime filter (`all` / `local` / `cloud`), and delivery run ID filter.
     - Glanceable session cards/rows showing provider badge, runtime pill, status dot, elapsed duration (`Xm Ys` / `Xh Ym`), assigned task, current activity, token count (or muted `Unavailable` pill with tooltip reason), optional `.delivery/` run/key/runTokens badge, and capability badges (`canKill`, `hasTokens`, `hasLiveActivity`).
     - Uses safe DOM text insertion (`textContent`) for all untrusted session fields (task titles, journal lines, provider messages) to prevent HTML/script injection.

4. `factory/scripts/monitor-server.ts` (new)
   - Exports `MONITOR_START_INVOCATION = "scripts/monitor-server.ts [repo-root] [--state-root <path>] [--port <port>]"`, `interface MonitorServerHandle { url: string; port: number; hostname: "127.0.0.1"; stop(): void }`, and synchronous `startMonitorServer(options: { repoRoot: string; stateRoot?: string; providers?: readonly SessionProvider[]; host?: string; port?: number; now?: () => Date }): MonitorServerHandle`.
   - Enforces strict IPv4 loopback binding synchronously before calling `Bun.serve`: accepts ONLY `host === "127.0.0.1"` (default `"127.0.0.1"`), throwing an `Error` synchronously for `"localhost"`, `"::1"`, `"0.0.0.0"`, and every other host. `stop()` calls `server.stop(true)` on the underlying Bun server.
   - Validates the HTTP `Host` header on every incoming request: accepts only `127.0.0.1` or `127.0.0.1:<port>` (matching digits after `:`), returning `403` JSON on any other `Host` header to block DNS rebinding.
   - Routes:
     - `GET /` -> `200 text/html; charset=utf-8` from `renderMonitorHtml()` with `Content-Security-Policy: default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'` and `X-Content-Type-Options: nosniff`.
     - `GET /api/sessions` -> calls `aggregateSessions`, applies optional query filters (`provider`, `runtime`, `runId`), returns `200 application/json` with `Cache-Control: no-store`.
     - Unknown routes -> `404 application/json`.
   - `if (import.meta.main)` CLI entry parses optional `[repo-root]`, `--state-root <path>`, and `--port <port>` (default `4319`), starts on `127.0.0.1`, and prints the URL.

## Test seams

Because `continuous-delivery: yes` is recorded in `.delivery/runs/agent-session-monitor.md`, the smallest complete public test seams are selected and persisted here:

1. **Aggregator + provider contract seam (`aggregateSessions`, `filterSessions`, and `sanitizeMessage` in `factory/scripts/monitor-types.ts`)**
   - *Catches:* Provider status isolation (`available`, `absent`, `failed`), thrown provider errors and exact message sanitization, deterministic sorting, Zod schema conformance, and multi-field filtering.
   - *Misses:* Real filesystem I/O and HTTP transport headers.
2. **Delivery worker provider seam (`createDeliveryWorkerProvider` and `parseKeysTable` in `factory/scripts/delivery-worker-provider.ts`) against temporary filesystem fixtures**
   - *Catches:* Active, idle, and reconciled `finishedAt` workers (including direct journal reads for finished workers), unescaped-pipe ledger and journal Keys parsing, per-run vs per-worker token attribution (no double-counting), per-run malformed `dispatch.json` / `.spend.json` isolation, fail-closed `loadSandbox` capability checks, `DELIVERY_STATE_ROOT` override + invalid unrelated env var resilience, missing directory handling, and strict read-only verification on `.delivery/runs/`, `.delivery/workers/`, and `.delivery/packets/`.
   - *Misses:* Live concurrent writes by an external coordinator process.
3. **HTTP server seam (`startMonitorServer` bound to `127.0.0.1` with `port: 0` and real `fetch` calls)**
   - *Catches:* Strict `127.0.0.1`-only bind enforcement (refusing `localhost` and `0.0.0.0`), DNS-rebinding `Host` header `403` rejection, `GET /` HTML and CSP headers, `GET /api/sessions` JSON contract and query-param filtering (`provider`, `runtime`, `runId`), and `404` responses.
   - *Misses:* Real browser DOM rendering and click interaction (HTML/JS structure and XSS-safe `textContent` construction are verified via static assertions).

## Rejected alternatives

- **Separate top-level `monitor/` package with React + Vite bundler:** Rejected because `factory/` has no bundler or React dependency and `install.sh` copies `factory/scripts/` directly into `_factory/scripts/`.
- **Tauri + Rust native desktop app in this repository:** Rejected during Phase 1 (operator selected Shape 1) to avoid adding Rust toolchains and 35-minute Windows installer builds to the Bun skill pack.
- **Accepting `localhost` bind host or omitting `Host` header checks:** Rejected because `localhost` can resolve to `::1` and omitting `Host` header validation exposes `/api/sessions` (and future Slice 2 stop routes) to browser DNS-rebinding attacks.
- **Copying per-run `.spend.json` tokens onto every worker row in multi-worker runs:** Rejected because summing session tokens in the dashboard header would double-count run spend across workers.
- **Checking only `existsSync` on `.delivery/sandbox.json`:** Rejected because a malformed or unconfirmed sandbox file would fail open and falsely advertise `canKill: true`.
- **Calling `loadConfig()` directly inside the monitor:** Rejected because unrelated invalid env vars (`REVIEW_TIMEZONE`, `BUDGET_MODE`) cause `loadConfig()` to throw and would break monitoring.
- **Writing monitor state or stop markers into `.delivery/runs/` ledgers:** Rejected because `openspec/specs/delivery-ledger-writes/spec.md` makes the coordinator the sole writer of run ledgers.
- **Exposing Kill endpoints in Slice 1:** Rejected to preserve the approved vertical-slice boundary; Slice 2 owns per-agent `Kill` and filter-aware `Kill All` controls so Slice 1 stays within the small-context budget.
