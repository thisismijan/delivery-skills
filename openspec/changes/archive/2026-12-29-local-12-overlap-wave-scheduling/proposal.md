# Proposal: Add file-overlap-aware wave scheduling to auto fan-out

## Why

Parallel auto fan-out dispatches up to `maxParallelWorktrees` independent tickets concurrently. When two ready tickets touch the same hot files—or when a ready ticket overlaps with an already-running worker's planned file footprint—concurrent execution produces avoidable merge conflicts and extra review rounds. Preventing overlapping dispatches before workers start keeps parallel waves clean without lowering `maxParallelWorktrees`, `maxAwaitingReview`, or changing blocking-edge semantics.

## What Changes

- Extend `factory/scripts/planned-paths.ts` with canonical path normalization (`normalizePlannedPath`, `normalizePlannedPaths`), symmetric overlap detection (`overlappingPaths`, `pathsOverlap`), change-map collection (`collectPlannedPaths`, `collectPlannedPathsFromRepo`), and a `collect` CLI subcommand so coordinators can assemble per-key planned path footprints cleanly.
- Extend `WorkerDispatch` in `factory/scripts/worker-watch.ts` with an optional `plannedPaths?: string[]` field on each worker entry so `dispatch.json` can record the planned footprint of running workers while keeping existing `dispatch.json` files valid.
- Extend `selectReadyWave` and `config.ts ready-wave` in `factory/scripts/config.ts` to accept optional per-key planned paths (via a 5th parameter in `selectReadyWave`, `--planned-paths <json-or-file>` in `ready-wave`, and/or `plannedPaths` on live workers in `dispatch.json`):
  - Preserve greedy order over eligible ready keys while checking later keys when an earlier key is held for overlap.
  - Hold any ready key whose normalized planned paths overlap with a live worker or an earlier key already selected for dispatch in the same wave, keeping it in `queued` and recording an explicit entry in `heldForOverlap` (`{ key, conflictsWith, overlappingPaths, reason }`).
  - Omit `heldForOverlap` when no key is held for overlap so existing callers without overlap metadata or with disjoint paths see 100% backward-compatible output.
- Update `skills/delivery/reference/auto-fan-out.md` so wave selection collects planned paths via `planned-paths.ts`, passes `--planned-paths` to `config.ts ready-wave`, records worker `plannedPaths` in `dispatch.json`, and logs each held overlapping key in ledger Decisions (`held <KEY> for file overlap with <other>: <paths>`).

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `worker-worktrees`: ready-wave selection avoids dispatching concurrent workers whose planned file paths overlap with each other or with live workers, and auto fan-out passes planned path footprints and records held keys in Decisions.

## Impact

- Updates `factory/scripts/planned-paths.ts` and adds `factory/scripts/planned-paths.test.ts` (new).
- Updates `factory/scripts/config.ts`, `factory/scripts/config.test.ts`, and `factory/scripts/worker-watch.ts`.
- Updates `skills/delivery/reference/auto-fan-out.md`.
- No new dependencies. Existing `ready-wave` callers, `maxParallelWorktrees`, `maxAwaitingReview`, and blocking-edge semantics remain unchanged.
- Out of scope: live worktree dirty-file collision monitoring, post-merge conflict resolution, and changing blocking-edge semantics in the frozen run contract.
