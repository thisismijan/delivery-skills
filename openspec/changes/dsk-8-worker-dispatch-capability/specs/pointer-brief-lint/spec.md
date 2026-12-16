# Spec Delta

## Purpose

Give host-dispatched same-VM workers a brief that proves the worktree and journal contract before the brief is emitted.

## ADDED Requirements

### Requirement: A host-dispatch brief carries a worktree path and a worker journal path
A fan-out brief for a host-dispatched worker SHALL carry a `WORKTREE` field and a `JOURNAL` field, each one absolute, normalized path. The journal path SHALL end in `/workers/<run-id>/<KEY>.md` for the brief's own key with a valid run id. A host-dispatch brief that breaks any of these rules SHALL fail the brief lint. Briefs checked without the host-dispatch option SHALL be judged as before.

#### Scenario: A complete host-dispatch brief passes
- **GIVEN** a brief with goal, scope, ruled-out, pointer CONTEXT, an absolute `WORKTREE`, and a `JOURNAL` ending in `/workers/<run-id>/<KEY>.md`
- **WHEN** the lint runs with the host-dispatch option
- **THEN** it reports no issue and exits zero

#### Scenario: A missing or malformed path fails
- **GIVEN** a host-dispatch brief that omits `WORKTREE`, uses a relative `WORKTREE`, omits `JOURNAL`, or names a journal for another key, outside a `workers` folder, with a `..` segment, or with an invalid run id
- **WHEN** the lint runs with the host-dispatch option
- **THEN** it reports each problem and exits non-zero

#### Scenario: Pinned coordinator context is enforced
- **GIVEN** a host-dispatch brief and the coordinator's workers folder and repository root
- **WHEN** the lint runs with the host-dispatch option and both pins, and the journal is not exactly the workers folder plus `<KEY>.md`, or the worktree equals the repository root
- **THEN** it reports each problem and exits non-zero, and a brief that matches both pins passes

#### Scenario: Paths with spaces and duplicate fields
- **GIVEN** a host-dispatch brief whose worktree and journal paths contain spaces, and a second brief that repeats the `WORKTREE` line
- **WHEN** the lint runs with the host-dispatch option
- **THEN** the first passes and the second fails naming the duplicate field

#### Scenario: A pin without the host-dispatch option is a usage error
- **GIVEN** the command line `check <brief.md> --workers-dir <dir>` with no `--host-dispatch`
- **WHEN** the lint command runs
- **THEN** it exits with the usage status and judges nothing

#### Scenario: The default lint is unchanged
- **GIVEN** a brief without the two fields that passes today
- **WHEN** the lint runs without the host-dispatch option
- **THEN** it still passes, and a brief that carries the two fields still passes and keeps them out of CONTEXT
