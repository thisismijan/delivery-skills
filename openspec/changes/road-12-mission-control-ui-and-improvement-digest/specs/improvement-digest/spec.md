# Spec Delta

## Purpose

Upgrade the localhost agent monitor into Delivery Mission Control with a run dependency DAG, live spend gauge, CSRF-protected human-in-the-loop approval inbox using compare-and-swap ledger writes, and a read-only cross-run Improvement Digest.

## ADDED Requirements

### Requirement: Run DAG, live spend gauge, and read-only verdict inspector (`GET /api/runs`)
`factory/scripts/monitor-runs.ts` and `monitor-server.ts` SHALL expose `GET /api/runs` returning normalized active and paused runs with ticket dependency edges (`blockedBy`), wave statuses, live spend vs. ceiling totals, pending human inbox items (red-zone, `needs-validation`, `[paused: budget]`), and scrubbed read-only holdout verdict summaries without mutating any run artifact.

#### Scenario: `GET /api/runs` aggregates ticket DAG, budget gauge, and pending inbox items read-only
- **GIVEN** a state root with a run ledger containing blocked and unblocked tickets, a `.spend.json` record, and an open `needs-validation` stop
- **WHEN** an HTTP client requests `GET /api/runs` with a valid `127.0.0.1` `Host` header
- **THEN** the response returns the ticket dependency graph, spend/ceiling values, and the exact `needs-validation` inbox item without modifying any file under `.delivery/`

### Requirement: CSRF-protected human-in-the-loop inbox with CAS ledger safety (`POST /api/runs/:runId/approve`)
`POST /api/runs/:runId/approve` SHALL require loopback `Host` and `Origin` headers plus the server's per-boot `X-Delivery-CSRF` token, accept only `red-zone`, `needs-validation`, and `budget-raise` actions with non-empty operator-authored confirmation text, and persist ledger changes strictly through `ledger-store.ts` compare-and-swap.

#### Scenario: Valid red-zone or needs-validation approval writes via CAS and rejects stale generations
- **GIVEN** a paused run at ledger generation `4` waiting on `red-zone abc-1-auth`
- **WHEN** an authenticated loopback client posts a `red-zone` approval with `expectedGeneration: 4` and operator words naming `red-zone abc-1-auth`, and a second client replays `expectedGeneration: 4`
- **THEN** the first request appends the `Approvals` line atomically (advancing generation to `5`) and returns HTTP `200`, while the stale replay returns HTTP `409` without overwriting the ledger

#### Scenario: Missing CSRF token or forbidden action kind is rejected fail-closed
- **GIVEN** a client calls `POST /api/runs/:runId/approve` without `X-Delivery-CSRF`, from a non-loopback `Origin`, or with `kind: "merge"` or `"skill-install"`
- **WHEN** `monitor-server.ts` handles the request
- **THEN** it returns HTTP `403` (for CSRF/Origin) or HTTP `400` (for forbidden kind) and makes zero filesystem mutations

### Requirement: Read-only cross-run Health & Improvement Digest (`GET /api/digest`)
`factory/scripts/improvement-digest.ts` and `GET /api/digest` SHALL aggregate papercut clusters, stage repair rates, and cross-run cost trends across recent runs strictly read-only, never fabricating token figures and never auto-applying skill improvements.

#### Scenario: Improvement digest ranks recurring papercut clusters across multiple runs read-only
- **GIVEN** a state root containing papercuts across three runs (two naming `execute` and one naming `draft`) and recorded spend summaries
- **WHEN** `improvement-digest.ts` and `GET /api/digest` run
- **THEN** `execute` ranks first with count `2`, exact `/delivery improve` seed commands are surfaced, and zero files under `.delivery/` or `skills/` are modified
