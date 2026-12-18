## 1. Tests

- [x] 1.1 Add unit and CLI tests in `factory/scripts/planned-paths.test.ts` covering path normalization (`./`, `\`, trailing `/`, case hygiene), exact and directory-containment overlap detection, and `planned-paths.ts collect`.
- [x] 1.2 Add unit and CLI tests in `factory/scripts/config.test.ts` covering overlapping ready keys skipping to disjoint later keys, overlap with running workers from `dispatch.json` and `--planned-paths`, normalized path overlap detection, disjoint/omitted backward compatibility, and interaction with `maxParallelWorktrees` and `maxAwaitingReview`.
- [x] 1.3 Add schema test in `factory/scripts/worker-watch.test.ts` proving `WorkerDispatch` accepts optional `plannedPaths` while rejecting malformed entries.
- [x] 1.4 Add documentation contract test in `factory/scripts/config.test.ts` proving `skills/delivery/reference/auto-fan-out.md` documents `planned-paths.ts`, `--planned-paths`, and ledger Decision logging for held overlapping keys.

## 2. Implementation

- [x] 2.1 Implement normalization, overlap helpers, change-dir collection, and `collect` CLI in `factory/scripts/planned-paths.ts`.
- [x] 2.2 Add optional `plannedPaths` field to `WorkerDispatch` in `factory/scripts/worker-watch.ts`.
- [x] 2.3 Implement overlap-aware greedy selection in `selectReadyWave` and `--planned-paths` + live-worker merging in `config.ts ready-wave`.
- [x] 2.4 Update `skills/delivery/reference/auto-fan-out.md` to document planned-path collection, `--planned-paths`, `dispatch.json` worker `plannedPaths`, and Decisions logging.
- [x] 2.5 Run `bun run check`, `bun run test`, `verify-change.ts`, and `skill-quality.ts check` to verify 100% pass.
