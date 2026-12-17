# Spec Delta

## Purpose

Provide a provider-agnostic localhost web monitor inside the delivery stack that aggregates live agent sessions from registered session providers, starting with `.delivery/` workers, without mutating run ledgers or resume packets.

## ADDED Requirements

### Requirement: Provider-agnostic session aggregation and status isolation
The monitor SHALL aggregate sessions from registered session providers into a normalized snapshot containing each provider's status (`available`, `absent`, or `failed`), an optional message, and normalized session rows with provider, runtime (`local` or `cloud`), status (`active`, `idle`, or `finished`), start time, duration, task, activity, token usage (or `Unavailable` with reason), optional delivery metadata, and capability flags (`canKill`, `hasTokens`, `hasLiveActivity`).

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
The monitor SHALL serve a JSON snapshot API (`GET /api/sessions`) and a compact dark HTML dashboard (`GET /`) bound strictly to `127.0.0.1`, enforcing loopback `Host` header validation to block DNS rebinding, supporting filtering by provider, runtime, and delivery run, showing capability badges (`canKill`, `hasTokens`, `hasLiveActivity`), showing token usage or `Unavailable`, and displaying non-blocking provider status notices.

#### Scenario: Operator loads dashboard and JSON snapshot on 127.0.0.1
- **GIVEN** the monitor server is started on `127.0.0.1` against a repository state root with delivery workers
- **WHEN** an HTTP client requests `GET /` and `GET /api/sessions` with a loopback `Host` header
- **THEN** `GET /` returns HTML containing the dashboard layout, filter controls, capability badges, and strict CSP headers, and `GET /api/sessions` returns valid JSON matching the normalized snapshot schema

#### Scenario: Query filtering narrows API session rows without dropping provider status
- **GIVEN** normalized sessions exist across multiple providers or delivery runs
- **WHEN** an HTTP client requests `GET /api/sessions?provider=delivery&runId=<run-id>`
- **THEN** the JSON response returns only sessions matching the requested filters while preserving the top-level provider status list

#### Scenario: Non-loopback host binding and DNS-rebinding Host headers are refused
- **GIVEN** a caller attempts to bind the server to a non-`127.0.0.1` host (including `localhost` or `0.0.0.0`), or sends an HTTP request whose `Host` header is not `127.0.0.1` or `127.0.0.1:<port>`
- **WHEN** startup validates the bind host or the server handles the request
- **THEN** non-`127.0.0.1` startup throws an error failing closed, and requests with a non-`127.0.0.1` `Host` header receive HTTP `403`
