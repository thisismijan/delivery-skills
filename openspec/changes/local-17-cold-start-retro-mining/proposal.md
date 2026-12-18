# Proposal: Add cold-start merged-change and revert mining to retro

## Why

`/delivery retro` currently requires prior `.delivery/runs/` ledgers, leaving newly onboarded repositories with no history to mine on day one. Exposing a read-only `recent-merged` operation across both GitHub and GitLab forge providers and adding a cold-start mining helper lets operators bootstrap recurring mistake classes and reverts into `test`, `lint-rule`, or one-line `REVIEW.md` proposals without editing files or creating remote work items.

## What Changes

- Add a strictly read-only `recent-merged` operation (`{ limit?: number }`, defaulting to `50`, capped at `100`) to `factory/scripts/forge-provider.ts`, `factory/scripts/mcp-normalize.ts`, `providers/github/github-forge.ts`, and `providers/gitlab/gitlab-forge.ts` returning normalized merged-change records (`{ ref, title, description?, url, mergedAt, isRevert, labels, notes: [{ author, body, createdAt? }] }`).
- Add `factory/scripts/retro-mine.ts` (library + CLI `mine <repoRoot> [--limit 50] [--input <normalized-json>]`) to detect reverts, filter bots/low-signal approvals, deterministically cluster recurring review comments and reverts occurring in at least two distinct merged changes, rank each qualifying class to the highest applicable fix level (`test`, `lint-rule`, `review-md`), include source change refs and URLs, report empty history cleanly with zero invented findings, and fail closed on forge errors or malformed inputs.
- Update `skills/delivery/workflows/retro.md` with a concise cold-start branch when `.delivery/runs/` has no prior ledgers while preserving all ledger-based retro steps and staying within the recorded `factory/skill-size-ceilings.json` ceiling.
- Document `recent-merged` in `factory/RUNTIME.md` and `docs/reference.md`.

## Capabilities

### New Capabilities

- `retro-mining`: Read-only cold-start mining of recent merged changes and reverts into recurring mistake classes and ranked fix proposals (`test`, `lint-rule`, `review-md`).

### Modified Capabilities

- `forge-operations`: Add the read-only `recent-merged` operation with full GitHub and GitLab parity.

## Impact

- Updates `factory/scripts/forge-provider.ts`, `factory/scripts/forge-provider.test.ts`, `factory/scripts/mcp-normalize.ts`, `providers/github/github-forge.ts`, `providers/gitlab/gitlab-forge.ts`, `factory/scripts/github-forge.test.ts`, and `factory/scripts/gitlab-forge.test.ts`.
- Adds `factory/scripts/retro-mine.ts` and `factory/scripts/retro-mine.test.ts`.
- Updates `skills/delivery/workflows/retro.md`, `skills/delivery/checks/delivery-specs.test.ts`, `factory/RUNTIME.md`, and `docs/reference.md`.
- Adds OpenSpec artifacts under `openspec/changes/local-17-cold-start-retro-mining`.
- Keeps `factory/skill-size-ceilings.json`, `factory/scripts/doctor.ts`, `factory/scripts/delivery-init.ts`, `skills/delivery/workflows/setup.md`, and `adapters/*` untouched.

## Out of Scope

- Automatically editing or committing `REVIEW.md`, tests, or lint configuration files.
- Creating remote work items from proposals.
- Changing ledger-based retro steps for repositories that already have delivery run ledgers.
- Ingesting `REVIEW.md` during Stage 3 code review.
