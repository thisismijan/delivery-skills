# Design: Active Local Worktree Filter for Collision Radar

## Architecture

1. **Session Eligibility Gate (`isCollisionEligibleSession` in `factory/scripts/monitor-collisions.ts`):**
   - Define `CollisionCandidateSession = AgentSession & { workspacePath?: string; cwd?: string }` so callers passing `AgentSession[]` remain fully compatible while sessions carrying a resolved `workspacePath` or `cwd` are typed cleanly without modifying `monitor-types.ts`.
   - Filter out every session where `session.runtime === "cloud"` or `session.status === "finished"` inside both `matchSessionsToWorktree` and `detectFileCollisions` (including `sessionHints` repo discovery and `hint.files` attribution).
2. **Strict Local Worktree Path Resolution (`resolveLocalWorktreePath`):**
   - Require absolute paths (`isAbsolute`) so bare repository names or relative strings never match.
   - When the normalized path exists on disk, inspect it with `lstatSync` and reject symbolic links or non-directories (`return null`), then normalize via `realpathSync` so macOS `/var` vs `/private/var` aliases match real git worktree paths identically.
   - When `lstatSync` fails with `ENOENT` (e.g., virtual paths in mocked unit tests), fall back to normalized `resolve(path)`; fail closed (`return null`) on other filesystem errors such as `ENOTDIR`.
3. **Strict Worktree Matching (`matchSessionsToWorktree`):**
   - Export `matchSessionsToWorktree` and return only genuinely matched eligible sessions (`[]` when none match).
   - If a session has an explicit path (`hint?.worktree`, else `session.workspacePath`, else `session.cwd`), match **only** when its resolved path strictly equals the worktree's resolved path (`resolvedSessionPath === resolvedWt`). Exact path equality prevents nested worktrees (such as `.delivery/worktrees/<key>`) from falsely matching their parent checkout.
   - Only when no explicit path is present, allow explicit `hint.branch === worktree.branch` or `session.delivery?.key` whole-token match against the worktree path/branch.
   - Remove all fallback text matching against `session.task`, `session.currentActivity`, and bare `session.repo`.
   - Keep the synthetic `worktree:<label>` (`provider: "git-worktree"`) fallback inside `detectFileCollisions` when a dirty worktree has zero matched sessions so uncommitted edits overlapping across two distinct dirty worktrees are still detected.
4. **Read-Only Git & Safety Preservation:**
   - Leave `READ_ONLY_GIT_FLAGS`, `readOnlyGitArgv` (`safeGitArgv`), `readOnlyGitEnv` (`GIT_OPTIONAL_LOCKS=0`), and `runReadOnlyGit` symlink/non-directory rejection unchanged.

## Test Seams

1. **Direct matching seam (`matchSessionsToWorktree`):**
   - *Catches:* Cross-worktree task/activity text mention non-leakage, cloud/finished exclusion, macOS/realpath normalization, symlink rejection, bare repo-name rejection, and nested worktree isolation.
   - *Misses:* Git CLI argument wiring (covered by `readOnlyGitArgv`, `runReadOnlyGit`, and `git-spawns-safe.test.ts`).
2. **End-to-end collision detection seam (`detectFileCollisions`):**
   - *Catches:* Zero collisions when 1 active local session shares a repo with finished/cloud sessions; high-severity collisions when 2 active non-cloud sessions resolve to the same dirty local worktree (both mocked and real git repos); medium-severity active+idle collisions; `sessionHints.files` filtering of cloud/finished sessions; and `CollisionReport` schema compliance.
   - *Misses:* HTTP caching and UI rendering (out of scope for MUX-2).

## Rejected Alternatives

- **Prefix/subdirectory matching (`workspacePath.startsWith(worktreePath)`):** Rejected because worker worktrees live inside `.delivery/worktrees/<key>` beneath the primary checkout; prefix matching would falsely bind every worker to the primary checkout.
- **Modifying `monitor-types.ts` to add `workspacePath`:** Rejected to stay strictly within MUX-2 file scope and avoid merge conflicts with sibling parallel slices.
