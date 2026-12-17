# Proposal: Wire live `usage.read` telemetry across Cursor, Claude Code, and Codex adapters

## Why

All three host adapters (`adapters/cursor/adapter.json`, `adapters/claude-code/adapter.json`, `adapters/codex/adapter.json`) currently declare `"usage.read": false`. As a result, `run-spend.ts`, `sessions.ts`, and retro cost reviews frequently fall back to `unavailable` or character-count estimates unless operators manually turn on `ROUTING_PROFILING=always`. Meanwhile, the repository *already* contains battle-tested local transcript and SQLite session readers (`claude-code-provider.ts`, `codex-cli-provider.ts`, `cursor-cli-provider.ts`, `cursor-ide-provider.ts`) built for the monitor. Bridging those readers into `usage.read` gives every run accurate, zero-overhead token telemetry by default.

## What Changes

- Add `factory/scripts/host-usage-reader.ts` exposing a uniform read-only `readHostUsage({ host, repoRoot, sessionId?, sinceIso? })` interface backed by the existing local session readers for Claude Code, Codex CLI, Cursor CLI, and Cursor IDE.
- Update `adapters/cursor/adapter.json`, `adapters/claude-code/adapter.json`, and `adapters/codex/adapter.json` (plus `adapter-contract.ts` verification) to mark `usage.read` available when the host's local usage store is readable, still failing gracefully to `source: "unavailable"` (never guessing tokens) when a session record is missing.
- Integrate `host-usage-reader.ts` into `capture-usage.ts`, `sessions.ts finish`, and `run-spend.ts record` so `BUDGET_MODE=report` / `enforce` and `/delivery sessions` record real input/output/cached token counts automatically with `ROUTING_PROFILING=off`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `run-spend-budget`: Source live token counts from verified local host session readers via `usage.read` without requiring diagnostic shadow profiling.
- `portable-runtime-contract`: Enable verified `usage.read` capability overlays in host adapters while keeping generic skills host-neutral.

## Impact

- Adds `factory/scripts/host-usage-reader.ts` + tests; updates `capture-usage.ts`, `run-spend.ts`, `sessions.ts`, `adapter-contract.ts`, and the three `adapters/*/adapter.json` manifests.
- Reuses existing read-only WAL/JSONL parsing from `claude-code-provider.ts`, `codex-cli-provider.ts`, `cursor-cli-provider.ts`, and `cursor-ide-provider.ts`; adds zero new external dependencies.
- Never fabricates or estimates token counts when host logs lack usage fields.

## Out of Scope

- Pricing tables or billing API calls against remote vendor dashboards (optional USD rates stay local/explicit).
- Changing monitor UI rendering (already reads tokens from the same providers).
