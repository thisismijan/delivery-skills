# Spec Delta

## Purpose

Show Cursor and Grok Build Cloud Agents in the provider-agnostic session monitor and allow stopping them remotely.

## ADDED Requirements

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
- **GIVEN** LOCAL-3 provides `stopSession` on the provider
- **WHEN** the monitor is used
- **THEN** HTTP stop routes and UI `Kill` / `Kill All` controls belong to LOCAL-2, which invokes `stopSession`; LOCAL-3 adds neither

#### Scenario: Remote stop succeeds or fails cleanly
- **GIVEN** a `cursor-cloud:<agentId>` session id
- **WHEN** `stopSession` posts to the stop endpoint and the API answers `2xx` or an error
- **THEN** it returns `ok: true` or `ok: false` with a credential-scrubbed message
