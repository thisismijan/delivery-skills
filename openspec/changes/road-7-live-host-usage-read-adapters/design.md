# Design: Wire live `usage.read` telemetry across Cursor, Claude Code, and Codex adapters

## Architecture

1. **Unified host usage adapter (`factory/scripts/host-usage-reader.ts`, new):**
   - Exports `readHostUsage(options: { host: "cursor" | "claude-code" | "codex"; repoRoot: string; sessionId?: string; sinceIso?: string; env?: Record<string, string | undefined> }): Promise<HostUsageResult>`.
   - Delegates strictly to existing read-only session providers:
     - `claude-code` -> `createClaudeCodeProvider` (`claude-code-provider.ts`)
     - `codex` -> `createCodexCliProvider` (`codex-cli-provider.ts`)
     - `cursor` -> `createCursorCliProvider` (`cursor-cli-provider.ts`) + `createCursorIdeProvider` (`cursor-ide-provider.ts`)
   - Matches by exact `sessionId` when supplied, or most recent active session bound to `repoRoot` since `sinceIso` (failing closed to `{ source: "unavailable", reason }` when ambiguous across multiple concurrent sessions in the same repo so spend is never misattributed).
   - Returns exact `{ source: "tokens", inputTokens, outputTokens, cachedInputTokens, totalTokens, sessionId, provider }` or `{ source: "unavailable", reason }` — NEVER estimates tokens from character counts.
2. **Adapter manifest overlays (`adapters/*/adapter.json`, `adapter-contract.ts`):**
   - Enable `usage.read` with `"mode": "native"` and `"invocation": "scripts/host-usage-reader.ts"` in `cursor`, `claude-code`, and `codex` adapter manifests.
   - `doctor.ts` probes read-only store accessibility and reports `usage.read` as ready or informational `Needs setup` (never blocking read-only or mutating stages).
3. **Automatic spend & session finish integration (`capture-usage.ts`, `sessions.ts`, `run-spend.ts`):**
   - Add `--from-host` option to `sessions.ts finish` and `run-spend.ts record` (called automatically by `step-gate.ts` / stage boundaries when `runtime-manifest.json` advertises `usage.read: available`).
   - Computes delta tokens between `sessions.ts start` baseline snapshot and `sessions.ts finish` snapshot so long-lived sessions record per-dispatch incremental spend rather than double-counting cumulative session totals.

## Dependencies & Ordering

- Reuses `claude-code-provider.ts`, `codex-cli-provider.ts`, `cursor-cli-provider.ts`, and `cursor-ide-provider.ts` already on `main`.
- Composes cleanly with `ROAD-5` (`delivery step`) and `ROAD-12` (Mission Control live budget gauge).

## Test Seams

1. **Host usage reader seam (`readHostUsage` in `factory/scripts/host-usage-reader.ts`) with fake providers / temp fixtures:**
   - *Catches:* Exact sessionId lookup, repoRoot+sinceIso lookup, delta token calculation across start/finish checkpoints, ambiguity fail-closed (`source: "unavailable"` when two sessions match without an id), and never fabricating estimates.
   - *Misses:* Undocumented future schema changes in host IDE SQLite layouts (covered by each provider's own fixture tests).
2. **Adapter contract & spend seam (`adapter-contract.test.ts`, `run-spend.test.ts`, `sessions.test.ts`):**
   - *Catches:* `usage.read` capability overlay in all three adapters, `BUDGET_MODE=enforce` pausing on real host-read token totals, and `generic-boundary.test.ts` remaining clean.

## Rejected Alternatives

- **Falling back to `chars / 4` token estimation when `usage.read` returns unavailable:** Rejected because `SDLC-CONSTITUTION.md` and `factory/RUNTIME.md` explicitly forbid fabricating token figures; unmeasured dispatches must stay labeled `unavailable`.
- **Duplicating SQLite/JSONL parsers inside `capture-usage.ts`:** Rejected to avoid drift from the hardened parsers already shipped in `LOCAL-4`..`LOCAL-7`.
