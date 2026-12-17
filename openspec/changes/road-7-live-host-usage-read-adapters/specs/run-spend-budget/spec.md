# Spec Delta

## Purpose

Connect the existing read-only local host session providers (`claude-code`, `codex`, `cursor`) to the `usage.read` runtime capability so token usage and budget ceilings use real measured telemetry by default.

## ADDED Requirements

### Requirement: Uniform read-only host usage reader with delta attribution
`factory/scripts/host-usage-reader.ts` SHALL read measured token usage (`inputTokens`, `outputTokens`, `cachedInputTokens`, `totalTokens`) from the active host's local session providers (`claude-code`, `codex`, `cursor`), compute non-negative per-dispatch deltas against a start snapshot, and return `{ source: "unavailable", reason }` whenever data is absent or ambiguous across concurrent sessions.

#### Scenario: Single matching host session returns measured token delta
- **GIVEN** a host provider reports a session with `1000` total tokens at dispatch start and `3400` total tokens at dispatch finish
- **WHEN** `readHostUsage` computes dispatch usage with the start snapshot
- **THEN** it returns `source: "tokens"` with `totalTokens: 2400` and exact breakdown fields without fabricating estimates

#### Scenario: Ambiguous concurrent sessions fail closed to unavailable
- **GIVEN** two active sessions in the same repository without an explicit `sessionId`
- **WHEN** `readHostUsage` queries usage for that repository
- **THEN** it refuses to guess and returns `{ source: "unavailable", reason }` describing the ambiguity

#### Scenario: Missing or unreadable host session store degrades safely
- **GIVEN** a host whose local session store does not exist or omits token fields
- **WHEN** `readHostUsage` and `sessions.ts finish --from-host` run
- **THEN** the dispatch finishes cleanly with `source: "unavailable"` and zero token fabrication

### Requirement: Host adapters advertise verified `usage.read`
`adapters/cursor/adapter.json`, `adapters/claude-code/adapter.json`, and `adapters/codex/adapter.json` SHALL advertise `usage.read` backed by `scripts/host-usage-reader.ts`, and `run-spend.ts` SHALL record live token spend when `ROUTING_PROFILING=off`.

#### Scenario: Enforced token budget pauses using real host-read tokens with profiling off
- **GIVEN** `BUDGET_MODE=enforce`, `BUDGET_UNIT=tokens`, `BUDGET_LIMIT=5000`, and `ROUTING_PROFILING=off`
- **WHEN** `run-spend.ts record --from-host` ingests a verified `5200`-token host usage reading
- **THEN** `run-spend.ts` persists `source: "tokens"` and triggers a `[paused: budget]` checkpoint
