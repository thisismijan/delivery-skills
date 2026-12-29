# Proposal: Active Local Worktree Filter for Collision Radar

## Why

Collision Radar (`factory/scripts/monitor-collisions.ts`) currently evaluates every session in the monitor snapshot regardless of runtime or lifecycle status and falls back to loose token matching against `session.task` and `session.currentActivity`. As a result, finished sessions and remote `cursor-cloud` sessions referencing the same repository name or branch text are falsely blamed for uncommitted local edits in a git worktree.

## What Changes

- Exclude sessions with `runtime === "cloud"` or `status === "finished"` from collision detection in both `detectFileCollisions` and `matchSessionsToWorktree` (including `sessionHints` repo and file attribution).
- Export `matchSessionsToWorktree` and restrict worktree matching strictly to resolved local worktree / `workspacePath` paths (`sessionHints[id].worktree`, `session.workspacePath`, `session.cwd`, normalized via `realpathSync` for existing non-symlink directories with symlink rejection intact, or explicit `sessionHints[id].branch` / delivery worktree tokens when no explicit path is set), removing fuzzy fallback matching against `session.task`, `session.currentActivity`, and bare `session.repo`.
- Add optional `workspacePath` to `AgentSession` and emit it from the local `claude-code`, `codex-cli`, `cursor-cli`, and `claude-desktop` providers; match a worktree root or a directory inside it, binding to the innermost known worktree.
- Keep all git queries strictly read-only (`safeGitArgv`, `--no-optional-locks`, `-c core.quotepath=false`, `GIT_OPTIONAL_LOCKS=0`), preserve symlink rejection, and preserve the `CollisionReport` Zod schema and `/api/collisions` response contract.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Restrict Collision Radar session eligibility to active non-cloud sessions and bind worktree matching strictly to resolved local worktree paths instead of fuzzy task/activity text.

## Impact

- Touches `factory/scripts/monitor-collisions.ts`, `monitor-types.ts`, the four local providers above, their tests, and `openspec/changes/mux-2-collision-active-local-worktrees/`.
- `/api/sessions` entries may now include `workspacePath`.
- No changes to `monitor-server.ts`, `monitor-ui.ts`, or the `/api/collisions` HTTP contract.
- No new runtime dependencies.

## Out of Scope

- Changes to the 2-second `/api/collisions` server cache TTL or dashboard card styling.
- Remote branch conflict detection across GitHub, GitLab, or Cursor Cloud sandboxes.
- Automatic git stash, lock, or merge conflict resolution actions.
