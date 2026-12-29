## 1. Tests

- [x] 1.1 Add failing TDD tests proving a dirty local git worktree with 1 active local session alongside finished and `cloud` sessions referencing the same repository name reports zero collisions.
- [x] 1.2 Add failing TDD tests proving two active non-cloud sessions whose `workspacePath` or worktree hints resolve to the same dirty local git worktree report a collision listing both sessions and all modified file paths (including realpath normalization and symlink rejection).
- [x] 1.3 Add failing TDD tests proving `matchSessionsToWorktree` maps two active non-cloud sessions in different local worktrees only to their own resolved worktree paths even when task/activity text mentions the other worktree name or branch, and rejects fuzzy fallback against task/activity/bare repo name.

## 2. Implementation

- [x] 2.1 Exclude `runtime === "cloud"` and `status === "finished"` sessions in `detectFileCollisions` and `matchSessionsToWorktree` (including `sessionHints`).
- [x] 2.2 Export `matchSessionsToWorktree` and implement strict resolved local worktree / `workspacePath` matching with `lstatSync` symlink rejection and `realpathSync` normalization, removing fuzzy task/activity fallback while preserving read-only git flags and `CollisionReport` contract.
- [x] 2.3 Verify `bun run check` and `bun test scripts/monitor-collisions.test.ts scripts/git-spawns-safe.test.ts` pass 100%.

## 3. Review follow-up (MR !139)

- [x] 3.1 Add failing tests for `workspacePath` surviving `aggregateSessions`, provider emission, and innermost-worktree subdirectory matching.
- [x] 3.2 Add `workspacePath` to `AgentSession`, emit it from the local providers, and pass known worktrees into `matchSessionsToWorktree`.
- [x] 3.3 Add match-precedence, ineligible `hint.repo`, and symlinked-parent coverage, each shown to fail under a matching mutation.

