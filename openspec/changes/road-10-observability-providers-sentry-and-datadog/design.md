# Design: Portable `observability.signals` capability with Sentry and Datadog providers

## Architecture

1. **Portable wrapper (`factory/scripts/observability-provider.ts`, new):**
   - Mirrors `forge-provider.ts` / `work-item-provider.ts` (`plan`, `<operation>`, `normalize`, `--help`) so host MCP observability tools (e.g., Sentry MCP or Datadog MCP) are planned first when present in `.delivery/runtime/mcp-inventory.<host>.json`, falling back to executable providers.
   - Supported strictly read-only operations:
     - `issue`: `{ idOrUrl }` -> normalized `{ id, title, culprit, count, userCount, firstSeen, lastSeen, release, sanitizedStackFrames[] }`.
     - `baseline`: `{ service, windowMinutes, release? }` -> normalized `{ errorRate, errorCount, p95LatencyMs?, capturedAt, windowMinutes }`.
     - `compare`: `{ baseline, service, release, afterWindowMinutes }` -> normalized `{ status: "ok" | "regressed" | "inconclusive", deltas, evidence }`.
   - Every string field runs through `scrubCommandOutput` (`output-scrub.ts`) and length caps (`worker-result-bounds.ts` style) so noisy stack traces or leaked PII/tokens never bloat context or logs.
2. **Sentry & Datadog providers (`providers/sentry/`, `providers/datadog/`):**
   - Both use `provider.json` v2 (`kind: "observability"`, `capabilities: ["observability.signals"]`) from `ROAD-9`, requiring zero hardcoded switches in `provider-contract.ts`.
   - Enforce read-only HTTP `GET` (and read-only query `POST` for Datadog metrics query v2) only; reject any unknown or mutating operation before making network calls.
3. **Workflow hooks (`skills/delivery/workflows/intake.md`, `skills/delivery/workflows/post-merge-verify.md`):**
   - In `intake.md`: when `observability.signals` is available and the triage input names an issue ID/URL, fetch `issue` to attach sanitized reproduction evidence.
   - In `post-merge-verify.md`: when `observability.signals` is available, run `compare` against the recorded readiness baseline; `regressed` stops verification and recommends rollback to the named operational owner, while `inconclusive` keeps verification open rather than guessing green.

## Dependencies & Ordering

- Depends on `ROAD-9` (declarative `provider.json` v2 contract with `kind: "observability"`).
- Independent of `ROAD-11` and `ROAD-12`.

## Test Seams

1. **Observability wrapper & scrubbing seam (`observability-provider.test.ts`):**
   - *Catches:* Read-only operation validation, refusal of unknown/mutating operations, secret/PII scrubbing of stack traces, `ok` / `regressed` / `inconclusive` comparison logic, and fail-closed handling of missing capability.
2. **Sentry & Datadog HTTP client seams (`sentry-signals.test.ts`, `datadog-signals.test.ts` with injectable `fetch`):**
   - *Catches:* Exact request construction, credential header handling without leaking keys on 401/403/404, response normalization, and empty-window `inconclusive` classification.

## Rejected Alternatives

- **Treating zero returned telemetry rows as `ok` during post-merge verification:** Rejected because zero data often means misconfigured service tags or ingest lag; failing closed to `inconclusive` prevents false-green deploy sign-off.
- **Letting `observability-provider.ts` resolve Sentry issues after a fix merges:** Rejected because mutating external incident state violates human-owned boundaries.
