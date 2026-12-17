# Design: Per-agent Kill and filter-aware Kill All controls

## Provider

`createDeliveryWorkerProvider` gains `stopSandboxWorker?: (repoRoot, runId, key) => Promise<{ ok, message }>`. The default wraps `stopSandbox` from `sandbox-run.ts` (which runs `<engine> rm --force <container>`), mapping `stopped: false` to `ok: false` and thrown errors to a sanitized message.

`stopSession(id)` parses `delivery:<runId>:<key>` (key must not contain `:`), runs `assertSafeRunId`, then re-lists sessions and requires the matching session to be `active` or `idle` and `canKill`. `loadSandbox` is checked through the same `sandboxState` helper. Any failure returns `{ ok: false, message }` without calling the stop function. Nothing is written to `.delivery/`.

## Server

Every route keeps the strict `127.0.0.1` Host check. For `POST`: a present `Origin` must parse as `http://127.0.0.1[:port]` (else 403), and `Content-Type` must be `application/json` (else 415).

- `POST /api/sessions/:id/kill`: the id is URL-decoded. Not found: 404. Found but `canKill: false` or provider lacks `stopSession`: 200 with `status: "skipped"` (a read-only row is an expected outcome, not a client error, so it shares the Kill All shape). Otherwise call `stopSession` and map to `stopped` or `failed`; throws become `failed` with `sanitizeMessage`.
- `POST /api/sessions/kill-all`: body `{ targetIds: string[] }` validated by zod (max 500 ids). Duplicates are removed. One snapshot is read, and each id is looked up in it. Ids absent from the snapshot are never discovered by filter, so a session started mid-request is never stopped.

## UI

State holds the latest snapshot and the active filter. Buttons render per card. A shared modal is built with `createElement` and `textContent`; Kill All computes targets from the currently displayed (already filtered) sessions at click time and freezes that list into the dialog. After a response a banner shows stopped, skipped, and failed counts and a refresh follows.
