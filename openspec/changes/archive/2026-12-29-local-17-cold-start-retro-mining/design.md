# Design: Cold-Start Merged-Change and Revert Mining in Retro

## Overview

This change adds a read-only cold-start path to `/delivery retro` backed by a forge-agnostic `recent-merged` operation across GitHub and GitLab and a deterministic mining library/CLI (`factory/scripts/retro-mine.ts`).

## Architecture

### 1. Forge Provider Contract (`factory/scripts/forge-provider.ts`)

- Adds `"recent-merged"` to `FORGE_OPERATIONS` as a strictly read-only operation (not in `MUTATION_OPERATIONS`, `GATED_OPERATIONS`, `PUBLICATION_OPERATIONS`, or `HUMAN_OWNED_OPERATIONS`).
- Input schema `RecentMergedForgeChangesInput`: `{ limit?: number }` (integer `1..100`, defaulting to `50`).
- Result schema `ForgeRecentMergedResult`:
  - `version: 1`
  - `provider: ProviderId`
  - `changes: ForgeMergedChange[]`, where each item is `{ ref, title, description?, url, mergedAt, isRevert, labels, notes: [{ author, body, createdAt? }] }`.
- Updates `assertBoundResult` to validate `result.provider === provider` for `ForgeRecentMergedResult` while continuing to verify item-level `provider` on `ForgeFindResult`.
- Updates `mcp-normalize.ts` so `normalize` supports `recent-merged` for session-tool results, while `plan` routes `recent-merged` to the executable forge adapter (matching `approvals` and `failures`, since merged-change mining requires notes alongside each merged change).

### 2. GitHub and GitLab Provider Parity (`providers/github/github-forge.ts`, `providers/gitlab/gitlab-forge.ts`)

- **GitHub (`handleRecentMerged`)**: Pages `GET /repos/{owner}/{repo}/pulls?state=closed&sort=updated&direction=desc`, filters to PRs with a valid `merged_at`, collects up to `limit` (default 50, capped at 100), sorts by `merged_at` descending, and reads `/issues/{number}/comments` and `/pulls/{number}/comments` for each merged PR to produce normalized `notes`.
- **GitLab (`handleRecentMerged`)**: Pages `GET /api/v4/projects/{project}/merge_requests?state=merged&order_by=updated_at&sort=desc`, collects up to `limit` (default 50, capped at 100), sorts by `merged_at` descending, and reads `/merge_requests/{iid}/discussions` (excluding `system: true` notes) to produce normalized `notes`.
- Both providers detect reverts identically (`Revert "..."`, `revert:`, `rollback`, `back out`, or `revert`/`rollback` labels), safely handle deleted/ghost note authors, and emit identical `ForgeRecentMergedResult` shapes.

### 3. Cold-Start Miner (`factory/scripts/retro-mine.ts`)

- Library exports `mineMergedChanges`, `runRetroMine`, `isRevertChange`, `RETRO_MINE_INVOCATION`, and CLI `mine <repoRoot> [--limit 50] [--input <normalized-json>] [--manifest <path>]`.
- **Filtering**: Excludes factory/bot authors (`factoryAuthors` config + standard bot suffixes/names) and trivial approval-only comments (`LGTM`, `Looks good`, `+1`, `/approve`, etc.).
- **Revert clustering**: Detects reverts from `isRevert`, title/description patterns, or revert labels; groups reverts sharing a topic/scope into specific revert classes (`revert-regression:<topic>`) and aggregates remaining ungrouped reverts into `revert-regression` when at least 2 distinct revert changes exist.
- **Comment clustering**: Matches substantive review comments against deterministic mistake categories (error handling, null/boundary, race/concurrency, auth/permission, input validation, path traversal, resource leak, missing tests, unsafe API/lint pattern, import boundary, domain/rollout judgement) and clusters remaining repo-specific recurring comments by normalized token overlap across distinct changes.
- **Threshold & ranking**: Keeps only classes appearing in `>= 2` distinct merged changes (`occurrences >= 2`). Ranks each qualifying class to the highest applicable fix level:
  1. `test` — behavior/invariant/regression bugs and reverts
  2. `lint-rule` — syntactic/API/import/pattern rules enforceable statically
  3. `review-md` — judgement-heavy domain gotchas expressed as a one-line `REVIEW.md` rule
- **Read-only & fail-closed**: Never writes repository files or creates remote work items. Empty history returns `{ ok: true, provider, scanned: 0, revertsScanned: 0, classes: [], proposals: [] }` (exit 0). Forge errors or malformed inputs return `{ ok: false, error, scanned: 0, classes: [], proposals: [] }` (exit 1) with zero invented findings.

### 4. Retro Workflow (`skills/delivery/workflows/retro.md`)

- Adds a concise `## Cold-start mining` branch invoked from `## Preconditions` when `.delivery/runs/` has no prior ledgers.
- Preserves all ledger-based retro steps (`### 1.` through `### 12.`), stays provider-agnostic (generic-boundary clean), and stays within `factory/skill-size-ceilings.json`.

## Verification Strategy

- Unit and CLI tests in `factory/scripts/retro-mine.test.ts` covering revert grouping, taxonomy + token-overlap clustering, bot/LGTM filtering, `occurrences >= 2` distinct-change threshold, fix-level ranking (`test`, `lint-rule`, `review-md`), read-only guarantees, empty history, and fail-closed error handling.
- Forge contract and provider parity tests in `factory/scripts/forge-provider.test.ts`, `factory/scripts/github-forge.test.ts`, and `factory/scripts/gitlab-forge.test.ts`.
- Skill contract tests in `skills/delivery/checks/delivery-specs.test.ts`, plus `bun run check`, `workflow-contracts.test.ts`, `bun run test:skills`, `skill-size.ts check`, `skill-quality.ts check`, `verify-change.ts`, and `plan-drift.ts`.
