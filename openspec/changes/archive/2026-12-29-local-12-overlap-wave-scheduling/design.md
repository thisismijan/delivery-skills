# Design: Add file-overlap-aware wave scheduling to auto fan-out

## Context

`config.ts ready-wave` currently slices eligible ready keys strictly by available worker slots (`maxParallelWorktrees - live.length`) and review queue room (`maxAwaitingReview - awaiting - live.length`). It has no awareness of which files each ready ticket or live worker plans to touch. Meanwhile, `planned-paths.ts` already extracts planned paths from OpenSpec `proposal.md` / `brief.md` `## Impact` sections and `.delivery.json` `affectedAreas` for `risk-zones.ts` and `characterize.ts`.

## Goals / Non-Goals

**Goals:**
- Prevent dispatching two concurrent workers in the same wave whose normalized planned paths overlap.
- Prevent dispatching a ready key whose normalized planned paths overlap with any live (non-finished) worker recorded in `dispatch.json` or `--planned-paths`.
- Continue scanning subsequent ready keys in greedy order so disjoint later keys still fill remaining capacity.
- Return structured, explicit overlap reasons (`heldForOverlap`) usable directly in ledger Decisions.
- Maintain 100% backward compatibility when planned-path metadata is omitted or all paths are disjoint.

**Non-Goals:**
- Changing live dirty-file collision monitoring (`monitor-collisions.ts`).
- Changing blocking-edge semantics in the run contract.
- Lowering `maxParallelWorktrees` or `maxAwaitingReview` defaults.

## Decisions

### Decision 1: Canonical path normalization and overlap matching in `planned-paths.ts`

`factory/scripts/planned-paths.ts` exports:
- `normalizePlannedPath(raw: string): string`: trims whitespace, converts `\` to `/`, normalizes segments via `path.posix.normalize` (removing leading `./`, redundant `/./`, and collapsing `//`), strips trailing slashes, and maps empty/`.` inputs to `""`. Preserves original case so `plannedPaths()` output remains valid for case-sensitive `git ls-files`.
- `normalizePlannedPaths(paths: readonly string[]): string[]`: normalizes, drops empty entries, deduplicates, and sorts.
- `overlappingPaths(left: readonly string[], right: readonly string[]): string[]`: compares normalized paths case-insensitively and handles both exact file matches (`a === b`) and directory containment (`a.startsWith(b + "/")` or `b.startsWith(a + "/")`), returning sorted unique overlapping paths (using the more specific path for directory containment and deterministic lexicographic tie-breaking when only case differs).
- `pathsOverlap(left: readonly string[], right: readonly string[]): boolean`: returns `overlappingPaths(left, right).length > 0`.
- `collectPlannedPaths(repoRoot, keyToChangeDir)` and `collectPlannedPathsFromRepo(repoRoot, keys)`: collects a `Record<string, string[]>` of normalized planned paths per key across explicit change directories or `<repoRoot>/openspec/changes/*` (matching `.delivery.json`'s `workItemKey` or change-dir slug prefix `<key-lowercase>-`).
- CLI subcommand `planned-paths.ts collect <repoRoot> <keys-json>`: prints the collected `Record<string, string[]>` JSON map to stdout (exit 0), or exits 2 on usage error / 1 on invalid input.

`plannedPaths(repoRoot, changeDir)` reuses `normalizePlannedPath` so `./factory/scripts/a.ts` and `factory/scripts/a.ts/` normalize identically everywhere.

### Decision 2: Optional `plannedPaths` on `WorkerDispatch` in `worker-watch.ts`

`WorkerDispatch` uses `.strict()` on each worker record. Adding `plannedPaths: z.array(z.string().trim().min(1)).optional()` allows coordinators to persist each dispatched worker's planned paths directly inside `dispatch.json` without breaking any existing `dispatch.json` file or weakening validation on malformed entries. Finished workers (those carrying `finishedAt`) are ignored by `liveWorkers(dispatch)`, so their planned paths no longer block subsequent waves.

### Decision 3: Greedy overlap-aware selection in `selectReadyWave` and `config.ts ready-wave`

`selectReadyWave<T>(keys, maxParallelWorktrees, live = [], review?, plannedPaths?)` keeps its first four parameters and return shape unchanged when no overlap holds occur:
- Capacity is `Math.min(freeWorkers, freeReviews)` as before.
- `occupied` is seeded with unique live workers from `live` that have non-empty normalized planned paths.
- Iterating through `keys` in order:
  1. If `dispatch.length >= capacity`: push `key` to `queued` and increment `deferredByCapacity` (do not emit an overlap hold because no capacity slot is available).
  2. Otherwise, check `candidatePaths` against every entry in `occupied` using `overlappingPaths`.
     - If one or more occupied entries conflict: push `key` to `queued` and record `{ key, conflictsWith, overlappingPaths, reason }` in `heldForOverlap`, where `reason` is `held <key> for file overlap with <conflictsWith>: <overlappingPaths>`.
     - Otherwise: push `key` to `dispatch` and, if `candidatePaths.length > 0`, append `{ key, paths: candidatePaths }` to `occupied`.
- `heldForReview` is set to `true` only when `freeReviews < freeWorkers && deferredByCapacity > 0`, ensuring keys held strictly for overlap do not falsely trigger `heldForReview` when review room remains.
- `heldForOverlap` is attached to the result only when `heldForOverlap.length > 0`, preserving exact backward compatibility with existing callers and tests.

`config.ts ready-wave` adds an optional `--planned-paths <json-or-file>` flag (accepted anywhere after `ready-wave`, in either `--planned-paths <val>` or `--planned-paths=<val>` form):
- Inline JSON (starting with `{`, `[`, or `null`) is parsed directly; other non-empty strings are read as UTF-8 file paths.
- Validated fail-closed as `Record<non-empty-key, non-empty-path[]>`.
- Merged with any `plannedPaths` recorded on live workers in `dispatch.json` (union + normalization per key).

### Decision 4: Auto fan-out documentation in `skills/delivery/reference/auto-fan-out.md`

Step 1 documents collecting planned paths via `bun "${FACTORY_ROOT}/scripts/planned-paths.ts" collect <repoRoot> '<keys-json>'`, passing `--planned-paths` to `config.ts ready-wave` while preserving the existing command prefix pinned by workflow contract tests, and logging each entry in `heldForOverlap` to ledger Decisions as `held <KEY> for file overlap with <other>: <paths>`. Step 5 notes recording each dispatched worker's `plannedPaths` alongside `dispatchedAt` in `dispatch.json` when available.

## Test Seams

| Seam | Catches | Misses |
|------|---------|--------|
| `normalizePlannedPath`, `overlappingPaths`, `collectPlannedPaths*`, and `planned-paths.ts collect` CLI (`planned-paths.test.ts`) | Normalization (`./`, `\`, trailing `/`, case), directory containment, repo collection, CLI exit codes | Upstream proposal authoring quality |
| `selectReadyWave` and `config.ts ready-wave` CLI (`config.test.ts`) | Greedy skip on overlap, live-worker overlap from `dispatch.json` and `--planned-paths`, cap + review-queue interaction, backward compatibility | Live agent runtime execution |
| `WorkerDispatch` parse (`worker-watch.test.ts`) | Optional `plannedPaths` accepted, malformed entries still rejected | External writers bypassing schema |
| Full `bun run check` and `bun run test` (including `workflow-contracts.test.ts`, `generic-boundary.test.ts`, `delivery-specs.test.ts`) | Type safety, formatting, workflow contracts, provider-agnostic boundary | — |
