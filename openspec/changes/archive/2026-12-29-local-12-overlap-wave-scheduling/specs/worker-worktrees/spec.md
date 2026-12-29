## ADDED Requirements

### Requirement: Ready-wave scheduling holds keys with overlapping planned file paths
`config.ts ready-wave` and `selectReadyWave` SHALL accept optional planned file
paths per ready key and per live worker (via `--planned-paths <json-or-file>`
and/or `plannedPaths` recorded on live worker entries in `dispatch.json`).
Paths SHALL be normalized consistently (forward slashes, no leading `./` or
trailing `/`, case-insensitive overlap comparison, and directory containment)
via `planned-paths.ts`.

When selecting a wave in greedy order up to available worker and review-queue
capacity:
- A ready key whose normalized planned paths overlap with any live worker or
  with any key already selected for dispatch in the same wave SHALL NOT be
  dispatched in that batch. It SHALL remain in `queued` and be recorded in
  `heldForOverlap` with its `key`, `conflictsWith`, `overlappingPaths`, and an
  explicit `reason`.
- Subsequent ready keys whose planned paths are disjoint from live workers and
  already-selected keys SHALL still be eligible to dispatch up to capacity.
- When no planned-path metadata is provided, or when all planned paths are
  disjoint, `ready-wave` SHALL preserve existing dispatch behavior and omit
  `heldForOverlap`.

Auto fan-out SHALL collect planned paths with `planned-paths.ts`, pass them to
`config.ts ready-wave`, and record held overlapping keys in ledger Decisions as
`held <KEY> for file overlap with <other>: <paths>`.

#### Scenario: Overlapping ready keys skip to disjoint later keys
- **GIVEN** `maxParallelWorktrees` is 4 and ready keys `KEY-1`, `KEY-2`, and `KEY-3`
- **AND** `KEY-1` plans to touch `factory/scripts/a.ts`, `KEY-2` plans to touch `./factory/scripts/a.ts`, and `KEY-3` plans to touch `factory/scripts/b.ts`
- **WHEN** `ready-wave` selects the next batch
- **THEN** `dispatch` is `["KEY-1", "KEY-3"]`
- **AND** `queued` is `["KEY-2"]`
- **AND** `heldForOverlap` records `KEY-2` conflicting with `["KEY-1"]` on `["factory/scripts/a.ts"]`

#### Scenario: Ready key overlaps with an already-running worker
- **GIVEN** a live worker `KEY-1` in `dispatch.json` whose `plannedPaths` include `src/shared.ts`
- **AND** ready keys `KEY-2` (touching `src/shared.ts`) and `KEY-3` (touching `src/other.ts`)
- **WHEN** `ready-wave` selects the next batch
- **THEN** `dispatch` is `["KEY-3"]`
- **AND** `queued` is `["KEY-2"]`
- **AND** `heldForOverlap` records `KEY-2` conflicting with `["KEY-1"]` on `["src/shared.ts"]`

#### Scenario: Disjoint paths or omitted metadata preserve existing behavior
- **GIVEN** ready keys with disjoint planned paths or no `--planned-paths` metadata
- **WHEN** `ready-wave` runs within `maxParallelWorktrees` and `maxAwaitingReview`
- **THEN** all eligible keys dispatch in order and `heldForOverlap` is omitted

#### Scenario: Capacity and review-queue limits take precedence over overlap holds
- **GIVEN** `maxAwaitingReview` leaves zero review slots available
- **WHEN** `ready-wave` runs with overlapping planned paths
- **THEN** `dispatch` is `[]`, `heldForReview` is `true`, and `heldForOverlap` is omitted

#### Scenario: Auto fan-out passes planned paths and logs held keys
- **WHEN** auto fan-out selects a batch with overlapping planned paths
- **THEN** `auto-fan-out.md` directs the coordinator to collect planned paths via `planned-paths.ts`, pass `--planned-paths` to `config.ts ready-wave`, and log `held <KEY> for file overlap with <other>: <paths>` in ledger Decisions
