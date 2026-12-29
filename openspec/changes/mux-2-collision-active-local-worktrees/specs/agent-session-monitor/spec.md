# Spec Delta

## Purpose

Restrict Collision Radar (`factory/scripts/monitor-collisions.ts`) to active non-cloud sessions bound to verified local git worktrees or workspace paths so finished and remote cloud sessions never trigger false file-collision alerts.

## MODIFIED Requirements

### Requirement: Active local worktree filtering for Collision Radar
Collision Radar (`detectFileCollisions` and `matchSessionsToWorktree`) SHALL exclude all sessions with `runtime === "cloud"` or `status === "finished"`, match eligible non-cloud sessions strictly by resolved local worktree or `workspacePath` (the worktree root or a directory inside it, bound only to the innermost known worktree, preserving symlink rejection and normalized `realpath` comparison) without falling back to fuzzy matching against `session.task`, `session.currentActivity`, or bare `session.repo`, and keep all git invocations strictly read-only with `safeGitArgv`, `--no-optional-locks`, `-c core.quotepath=false`, and `GIT_OPTIONAL_LOCKS=0`.

#### Scenario: Finished and cloud sessions on the same repository produce zero collisions
- **GIVEN** a dirty local git worktree alongside one active local session and one finished or `cloud` session referencing the same repository name
- **WHEN** `detectFileCollisions` evaluates collisions
- **THEN** the report excludes the finished and `cloud` sessions and reports zero collisions

#### Scenario: Two active non-cloud sessions resolved to the same dirty local worktree report a collision
- **GIVEN** two active non-cloud sessions whose `workspacePath` or worktree hints resolve to the same local git worktree with uncommitted changes
- **WHEN** `detectFileCollisions` runs
- **THEN** it reports a collision that lists both sessions and the modified file paths

#### Scenario: Active non-cloud sessions in different local worktrees ignore cross-worktree task text
- **GIVEN** two active non-cloud sessions in different local worktrees whose task text mentions the other worktree name
- **WHEN** `matchSessionsToWorktree` matches sessions
- **THEN** each session maps only to its own resolved local worktree path

#### Scenario: A session in a nested worktree binds only to the innermost worktree
- **GIVEN** a worktree nested inside the parent checkout and an active session whose `workspacePath` is in a subdirectory of the nested worktree
- **WHEN** `detectFileCollisions` matches sessions
- **THEN** the session binds to the nested worktree and not to the parent checkout

#### Scenario: Local provider sessions carry their working directory to Collision Radar
- **GIVEN** two active local provider sessions, without delivery linkage, working in the same dirty git worktree
- **WHEN** their snapshot from `aggregateSessions` is passed to `detectFileCollisions`
- **THEN** each session keeps its optional `workspacePath` and the report lists both as colliding

#### Scenario: A provider omits a working directory that is not absolute
- **GIVEN** a local provider session whose recorded working directory is missing or relative
- **WHEN** the provider lists sessions
- **THEN** the session has no `workspacePath`
