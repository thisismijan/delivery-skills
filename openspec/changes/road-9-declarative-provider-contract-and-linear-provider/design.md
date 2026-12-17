# Design: Declarative `provider.json` v2 contract and Linear tracker provider

## Architecture

1. **Declarative `provider.json` v2 schema (`factory/scripts/provider-contract.ts`):**
   - Zod schema `ProviderManifestV2`:
     ```ts
     {
       name: SafeProviderId,
       version: 2,
       kind: "forge" | "tracker" | "spec-tool" | "observability",
       capabilities: CapabilityId[],
       executables: Record<CapabilityId, SafeExecutableName>,
       credentials?: {
         anyOf: Array<{ env?: string[]; fileEnv?: string; homeFile?: string }>
       },
       requiredSettings?: string[],
       optionalSettings?: string[],
     }
     ```
   - `provider-contract.ts` retains v1 fallback parsing for compatibility while reading `executables`, `credentials`, and `requiredSettings` directly from v2 manifests.
   - `install.sh` copies each selected provider's sanitized `provider.json` into `_factory/providers/<name>.json` so `doctor.ts` and `work-item-config.ts` probe any installed third-party provider dynamically without hardcoded names!
   - Credential probes strictly check presence (`Boolean(env[k]?.trim())` or `existsSync(path)`), never returning or logging secret strings.
2. **Linear tracker provider (`providers/linear/linear-tracker.ts`):**
   - Follows the exact version-1 JSON stdin/stdout envelope contract documented in `docs/extending.md` (zero shell invocation, zero secrets on argv).
   - Reads `LINEAR_API_KEY` or `LINEAR_TOKEN_FILE` (or dedicated `~/linear-token`, never `~/token`).
   - Required repository setting: `team` (e.g., `--setting team=ENG`); optional settings: `project`, `cycle`, `assignee`.
   - Supported operations:
     - `read`: query issue by identifier (`ENG-123`) returning normalized title, description, labels, state, blockers (`inverseRelations` / `relations` of type `blocks`), and comments.
     - `list`: query team issues filtered by project/cycle/parent.
     - `create`: create issue under confirmed `team` (and optional `project`/`cycle`/`assignee`) with audit marker and idempotency check.
     - `link`: create `blocks` relation between two approved issue keys.
     - `note`: attach comment to issue (`approved: true` required; dry-run prints preview).
     - `board-states` / `board-move`: read team `workflowStates` for `board-status.ts propose` and advance forward only to operator-confirmed state IDs (never moving to `canceled` or backwards).
   - Maps HTTP 401/403/404 and GraphQL `errors` through `provider-error.ts` with clear credential-source remediation and zero secret echoing.
3. **Linear MCP aliases (`factory/scripts/mcp-catalogues.ts`):**
   - Add read/create/comment Linear MCP tool aliases and explicitly list `delete_issue`, `archive_issue`, and unrestricted `update_issue` state transitions under `forbidden`.

## Dependencies & Ordering

- Builds cleanly after `ROAD-2` (dedicated token files, neutral wrapper defaults).
- Directly unlocks `ROAD-10` (observability providers reuse the exact `provider.json` v2 schema with `kind: "observability"`).

## Test Seams

1. **Declarative registry seam (`provider-contract.test.ts`, `doctor.test.ts`, `work-item-config.test.ts`):**
   - *Catches:* Loading a synthetic third-party `provider.json` v2 (`acme-tracker`) with zero edits to `provider-contract.ts`, probing its executables, credentials, and `requiredSettings`, and refusing invalid manifests fail-closed.
   - *Misses:* External executable bugs in third-party binaries.
2. **Linear provider seam (`providers/linear/linear-tracker.test.ts` with injectable `fetch` mock):**
   - *Catches:* All GraphQL operations (`read`, `list`, `create`, `link`, `note`, forward state lookup), HTTP 401/404 and GraphQL error normalization without leaking `LINEAR_API_KEY`, dry-run vs `approved: true`, and refusal of delete/close operations.

## Rejected Alternatives

- **Executing arbitrary JavaScript plugin hooks inside `doctor.ts`:** Rejected because untrusted plugin code running during read-only `doctor` violates least privilege; declarative JSON credential/executable specs cover 99% of providers safely.
- **Mapping Linear's generic `update_issue` MCP tool for all fields:** Rejected because `update_issue` can close or cancel issues, violating the human-owned tracker-close boundary.
