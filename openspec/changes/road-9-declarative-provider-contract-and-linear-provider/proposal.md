# Proposal: Declarative `provider.json` v2 contract and Linear tracker provider

## Why

As `docs/extending.md` explicitly notes, `factory/scripts/provider-contract.ts` hardcodes executable maps, credential probes, and required repository settings for only `github`, `gitlab`, and `jira`. Any new forge or tracker — starting with Linear, which is heavily used by Cursor and Claude Code engineering teams — cannot plug into `install.sh` overlays or `doctor.ts` readiness probes without editing core factory scripts. Making `provider.json` declarative unlocks a true third-party provider ecosystem (Bitbucket, Azure DevOps, Gitea, Shortcut, Linear) and proving it end-to-end with `providers/linear/` delivers the #1 missing tracker immediately.

## What Changes

- Upgrade `factory/scripts/provider-contract.ts` to support declarative `provider.json` v2 manifests (backward-compatible with existing v1 manifests):
  - `executables`: capability -> executable name map (e.g., `{ "tracker.item": "linear-tracker" }`).
  - `credentials`: declarative list of `env` vars (supporting `allOf` / `anyOf` groups) and dedicated token file paths (never printing values).
  - `requiredSettings`: repository settings required by `/delivery init --setting <k>=<v>` (e.g., `["team"]` for Linear, `["project"]` for Jira).
  - `mcpAliases`: optional session-tool binding metadata or catalogue hook.
- Migrate `providers/github/provider.json`, `providers/gitlab/provider.json`, and `providers/jira/provider.json` to v2 manifests and remove hardcoded per-provider tables from `provider-contract.ts`, `doctor.ts`, and `work-item-config.ts`.
- Ship `providers/linear/` (`provider.json`, `linear-tracker.ts`, `setup.sh`, `README.md`, and GraphQL fixtures) implementing the portable `tracker.item` operations (`list`, `read`, `create`, `link`, `note`, plus forward-only board status sync via `board-status.ts`) over Linear's GraphQL API using `LINEAR_API_KEY` or `LINEAR_TOKEN_FILE`, while never exposing delete, close, cancel, or arbitrary status mutations.
- Add Linear MCP session-tool aliases to `factory/scripts/mcp-catalogues.ts` (explicitly forbidding destructive/close/archive Linear MCP tools).

## Capabilities

### New Capabilities

- `declarative-provider-registry`: Data-driven `provider.json` v2 schema that lets any forge, tracker, or spec-tool provider register executables, credential probes, and required settings with zero edits to core factory scripts.
- `linear-work-items`: Portable Linear work-item provider (`providers/linear/`) supporting `list`, `read`, `create`, `link`, `note`, and confirmed forward-only workflow state sync.

### Modified Capabilities

- `portable-runtime-contract`: Replace hardcoded provider lookup tables in `provider-contract.ts` and `doctor.ts` with manifest-driven readiness checks.
- `generic-work-items`: Validate required per-repository settings from the selected provider's manifest rather than a hardcoded constant.

## Impact

- Refactors `provider-contract.ts`, `doctor.ts`, `work-item-config.ts`, `mcp-catalogues.ts`; adds `providers/linear/` + comprehensive mocked GraphQL unit tests; updates `docs/extending.md` and `providers/README.md`.
- Generic boundary remains 100% intact (`skills/` and `factory/RUNTIME.md` never name Linear or any tracker).
- Zero new third-party dependencies (uses native `fetch` and `zod`).

## Out of Scope

- Bitbucket, Azure DevOps, Gitea, and Shortcut providers (immediately unblocked by this change as independent follow-up PRs).
- Destructive Linear mutations (delete issue, archive, close/cancel) — those remain human-owned.
