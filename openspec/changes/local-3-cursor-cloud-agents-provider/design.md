# Design: Cursor Cloud Agents session provider

## Architecture

`factory/scripts/cursor-cloud-provider.ts` exports `createCursorCloudProvider(options?: { env?; apiBaseUrl?; fetchFn?; timeoutMs? }): SessionProvider` with `id: "cursor-cloud"`.

- Key: `CURSOR_API_KEY` from `options.env ?? process.env`, trimmed. Empty means `absent` with message `CURSOR_API_KEY is not set` and no fetch.
- List: `GET <apiBaseUrl>/v0/agents` (default `https://api.cursor.com`) with `Authorization: Basic base64(key:)` and `AbortSignal.timeout(timeoutMs)`. Non-2xx or thrown errors yield `failed`.
- Status mapping: running/creating/pending -> `active`; idle/waiting -> `idle`; finished/stopped/failed/expired/error/cancelled -> `finished`; unknown -> `active`.
- Pagination: follows `nextCursor` via `?cursor=` up to 5 pages, stopping on a repeated cursor; later-page failures yield partial results with a warning.
- Usage deadline: lookups run only for active/idle agents lacking list-payload usage, concurrently, under one `AbortController` with `usageTimeoutMs` (default `min(timeoutMs, 1500)`).
- Tokens: read `usage`/`tokenUsage` fields on the agent payload when present. Otherwise try `GET /v0/agents/<id>/usage`; `403` with `feature_unavailable` (or any failure, or missing fields) yields `{ available: false, reason }` and `hasTokens: false`. Usage failures never fail the provider.
- Scrubbing: every message is passed through a scrubber removing the key, the base64 of `key:`, and the full Basic header, then `sanitizeMessage`. Raw response bodies are never echoed, only status codes.
- Stop: parses `cursor-cloud:<agentId>`, `POST /v0/agents/<encoded id>/stop`.
- `monitor-server.ts` adds the provider to the default providers array.

## Test seams

Public `createCursorCloudProvider` with an injected `fetchFn` mock; the server default list is checked via `/api/sessions` provider statuses.
- *Catches:* mapping, degradation, leak scrubbing, stop. *Misses:* the real API's payload shape, which is assumed from public docs.

## Rejected alternatives

- Reading Cursor desktop Keychain cookies: out of scope and unsafe.
- Failing the provider on usage errors: would hide healthy sessions.
