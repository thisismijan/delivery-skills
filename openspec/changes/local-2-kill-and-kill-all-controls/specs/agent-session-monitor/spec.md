# Spec Delta

## ADDED Requirements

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
