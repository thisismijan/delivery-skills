# Spec Delta

## Purpose

Show that host-managed same-VM workers are reconciled by the same watch, idle, and close checks as every other worktree worker.

## ADDED Requirements

### Requirement: Host-managed same-VM workers reconcile through the existing checks
When the fan-out gate selects host-dispatched `local-worktree` mode, the wave SHALL use the same dispatch ledger, journals, watch, idle reconciliation, and worktree close commands as a plain-worktree wave. No sandbox configuration SHALL be needed, and a worktree holding uncommitted or unpushed work SHALL be kept.

#### Scenario: A host-dispatched wave settles cleanly
- **GIVEN** a manifest advertising host-managed `local-worktree` dispatch, no sandbox file, and two ready keys with linted host-dispatch briefs, worktrees, and journals
- **WHEN** one worker finishes with a terminal journal status and its branch is pushed, the other goes quiet past the idle limit, and the coordinator runs watch, idle reconciliation, and close
- **THEN** the watch names the finished and the idle worker, idle reconciliation returns `resume: "review"` with the open change's ref and head for the idle worker, whose journal names that head, and close removes the clean pushed worktree and keeps the other with its reasons

### Requirement: Fan-out documentation names the dispatch gate
The auto fan-out reference SHALL tell the coordinator to run the dispatch gate before the first batch, to stop once with the printed message on a refusal, and never to fall back to serial execution. The fan-out brief reference SHALL list the host-dispatch fields. Neither SHALL name a host or vendor product.

#### Scenario: The references name the gate and the fields
- **GIVEN** the auto fan-out reference and the fan-out brief reference
- **WHEN** the workflow contract tests read them
- **THEN** the first names the gate command, each gate exit meaning, the no-fallback rule, and still names the sandbox check command with its own exit meanings, the second names the two fields and the two lint pins, the reference docs say a declaration belongs in the adapter file because a reinstall regenerates the manifest, and the generic boundary test still passes
