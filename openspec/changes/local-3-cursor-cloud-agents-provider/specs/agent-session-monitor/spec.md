# Spec Delta

## Purpose

Show Cursor and Grok Build Cloud Agents in the provider-agnostic session monitor and allow stopping them remotely.

## ADDED Requirements

### Requirement: Cursor Cloud Agents session provider
The monitor SHALL list Cloud Agents from the Cursor API when `CURSOR_API_KEY` is set, as `cursor-cloud` sessions with runtime `cloud`, duration, task, activity, and tokens or `Unavailable`. It SHALL report `absent` without a network call when the key is unset.

#### Scenario: Active and finished Cloud Agents are listed with tokens
- **GIVEN** a valid `CURSOR_API_KEY` and an API returning running and finished agents, one with token counts
- **WHEN** the provider lists sessions
- **THEN** each agent has runtime `cloud`, mapped status, duration, task, and activity, and token counts are reported where present

#### Scenario: Token usage degrades on feature_unavailable
- **GIVEN** the token usage lookup returns `403` with `feature_unavailable`
- **WHEN** the provider lists sessions
- **THEN** the provider stays `available` and tokens show `Unavailable` with a plan reason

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

#### Scenario: Remote stop succeeds or fails cleanly
- **GIVEN** a `cursor-cloud:<agentId>` session id
- **WHEN** `stopSession` posts to the stop endpoint and the API answers `2xx` or an error
- **THEN** it returns `ok: true` or `ok: false` with a credential-scrubbed message
