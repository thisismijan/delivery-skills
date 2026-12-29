# Spec Delta

## Purpose

Enable cold-start retro mining of recent merged changes and reverts through the portable forge provider across GitHub and GitLab so newly onboarded repositories can bootstrap recurring mistake classes into ranked `test`, `lint-rule`, or `REVIEW.md` proposals without prior delivery ledgers.

## ADDED Requirements

### Requirement: Read-only recent-merged operation across GitHub and GitLab forge providers

`factory/scripts/forge-provider.ts` SHALL expose a strictly read-only `recent-merged` operation accepting `{ limit?: number }` (default `50`, maximum `100`) and returning a validated `ForgeRecentMergedResult` containing `{ version: 1, provider, changes: [{ ref, title, description?, url, mergedAt, isRevert, labels, notes: [{ author, body, createdAt? }] }] }`. Both `providers/github/github-forge.ts` and `providers/gitlab/gitlab-forge.ts` SHALL implement `recent-merged` with identical normalized output schemas, without performing any mutations.

#### Scenario: GitHub and GitLab return identical normalized recent-merged payloads

- **GIVEN** a GitHub or GitLab repository with merged changes including reverts and review comments
- **WHEN** `recent-merged` runs with `{ limit: 50 }` (or omitted `limit`)
- **THEN** both providers return `ForgeRecentMergedResult` records with `ref`, `title`, `url`, `mergedAt`, `isRevert`, `labels`, and non-system `notes`
- **AND** no mutating HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`) are issued

### Requirement: Cold-start retro mining extracts recurring classes at occurrences >= 2

`factory/scripts/retro-mine.ts` SHALL mine recent merged changes read-only (from `forge-provider.ts` or `--input <normalized-json>`) and extract recurring review comments and reverts appearing in at least two distinct merged changes (`occurrences >= 2`), grouping each qualifying class with links to all source changes (`ref`, `title`, `url`, `mergedAt`). Single-occurrence comments, bot/factory authors, and trivial approval comments SHALL NOT produce qualifying proposals.

#### Scenario: Recurring comments and reverts across two or more distinct changes qualify while single-offs are excluded

- **GIVEN** normalized merged changes containing at least two distinct changes with the same recurring review issue, at least two reverts, and several single-change or bot/LGTM comments
- **WHEN** `retro-mine.ts mine` runs
- **THEN** each recurring class spanning at least two distinct changes is emitted with source change links
- **AND** single-occurrence issues, bot comments, and trivial approvals are excluded

### Requirement: Fix-level ranking and strictly read-only proposals

For every qualifying mistake class (`occurrences >= 2`), `factory/scripts/retro-mine.ts` SHALL recommend the highest applicable fix level in priority order (`test` > `lint-rule` > `review-md`) without editing any repository file or creating remote work items.

#### Scenario: Qualifying classes map to test, lint-rule, or one-line REVIEW.md proposals read-only

- **GIVEN** qualifying classes covering a revert/behavior bug, a static unsafe API/import pattern, and a judgement-heavy domain gotcha
- **WHEN** `retro-mine.ts mine` produces proposals
- **THEN** they are ranked to `test`, `lint-rule`, and `review-md` respectively
- **AND** the repository working tree remains completely unchanged

### Requirement: Empty merged history and fail-closed error handling

When merged history is empty, `retro-mine.ts` SHALL exit `0` and emit `{ ok: true, scanned: 0, classes: [], proposals: [] }` with zero invented findings. When the forge provider fails or input JSON is malformed, `retro-mine.ts` SHALL fail closed with non-zero exit status, `ok: false`, a clear error reason, and zero invented findings.

#### Scenario: Empty history reports zero classes cleanly and forge failure fails closed

- **GIVEN** either an empty merged-change listing or a failing/malformed forge response
- **WHEN** `retro-mine.ts mine` runs
- **THEN** empty history exits `0` with `scanned: 0`, `classes: []`, and `proposals: []`
- **AND** a forge error or malformed input exits non-zero with `ok: false`, an error message, and zero findings

### Requirement: Cold-start retro workflow branch stays generic and within size ceiling

`skills/delivery/workflows/retro.md` SHALL provide a concise cold-start branch invoking `retro-mine.ts mine` read-only when `.delivery/runs/` has no prior ledgers, while preserving all existing ledger-based retro steps (`1..12`), generic-boundary compliance, and its recorded byte ceiling in `factory/skill-size-ceilings.json`.

#### Scenario: Retro workflow routes ledgerless repositories to read-only cold-start mining

- **GIVEN** `skills/delivery/workflows/retro.md`
- **WHEN** checked by the skill contract suite and size-ceiling check
- **THEN** it routes repositories with no prior `.delivery/runs/` ledgers to `retro-mine.ts mine`, presents ranked proposals read-only, handles empty history and forge failures cleanly, preserves steps 1 through 12, and stays within its recorded byte ceiling
