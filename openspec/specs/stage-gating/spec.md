# stage-gating

## Purpose

Stops mutating stages on a host that does not declare an enforced mutation boundary, while read-only stages remain available.
## Requirements
### Requirement: Mutating stages require enforced mutation boundaries
A mutating stage SHALL NOT start on a host that does not declare enforced mutation boundaries, and read-only stages SHALL remain available on every host.

#### Scenario: Unenforced host
- **WHEN** a mutating stage starts on a host declared unenforced
- **THEN** the stage stops with a reason, while read-only stages still run

#### Scenario: Unknown host or stage
- **WHEN** the host capability or the stage is missing or unrecognised
- **THEN** the stage is denied

#### Scenario: Enforced host
- **WHEN** a mutating stage starts on a host declared enforced
- **THEN** the stage is allowed

### Requirement: Host declarations follow real enforcement
A host SHALL be declared enforced only after setup verifies a real denial hook. Claude Code verifies PreToolUse. Cursor verifies `hooks.json`. Static adapter declaration alone SHALL NOT authorize a mutating stage.

#### Scenario: Cursor mutating stage without a verified hook
- **WHEN** a mutating stage starts on Cursor before hook verification
- **THEN** it is blocked

#### Scenario: Cursor mutating stage with a verified hook
- **WHEN** Cursor setup has persisted and verified `hooks.json`
- **THEN** mutating stages are allowed

### Requirement: The land stage is constitution gated
The SDLC constitution SHALL declare a ticket-scoped, mutating `land` stage
whose only write is `change-land`. `merge` SHALL stay a human-owned action,
meaning any merge outside the land gate.

#### Scenario: Run contract permits landing
- **WHEN** a frozen run contract lists `change-land` and the ticket
- **THEN** the land stage check passes

#### Scenario: Run contract predates landing
- **WHEN** a frozen run contract does not list `change-land`
- **THEN** the land stage check fails and the merge waits for a person

### Requirement: Advisory output gets one repair turn and gates stay strict
Every subagent output SHALL be listed as gating or advisory. A gating output
that fails to parse SHALL fail closed at once with no repair. An advisory output
that fails to parse SHALL get one repair turn from the same subagent, doing no
new work, and a second failure SHALL fail closed. An output not on the list
SHALL be treated as gating.

#### Scenario: Malformed lens candidates
- **WHEN** a review lens returns a report that cannot be parsed
- **THEN** that lens gets one repair turn, and a second failure stops the review

#### Scenario: A malformed gating verdict
- **WHEN** a feasibility or holdout verdict cannot be parsed
- **THEN** the run fails closed at once

### Requirement: Stage preflight enforces constitution, run contract, mutation gate, and work-item config fail-closed

`factory/scripts/stage-preflight.ts` SHALL expose `runStagePreflight` and a CLI invocation `scripts/stage-preflight.ts <stage> <repo-root> <runtime-manifest.json> [--contract <run-contract.json> | --run-id <run-id>] [--ticket <work-item-key>]`. It SHALL compose `loadConstitution`, `parseFrozenRunContract`, and `checkRunContract` from `factory/scripts/sdlc-constitution.ts`, `canStartStage` from `factory/scripts/stage-gating.ts`, and `workItemSelectionStatus` from `factory/scripts/work-item-config.ts` without weakening any check.

- It SHALL always verify the live SDLC constitution.
- It SHALL always load the runtime manifest and run `canStartStage` for `<stage>`.
- When `--contract <path>` is passed, it SHALL require that file to exist, parse as a valid frozen run contract, and pass `checkRunContract` for `<stage>` and `--ticket`.
- When `--run-id <run-id>` is passed, it SHALL resolve `<state-root>/runs/<run-id>.run-contract.json` via `resolveStateRoot`; if the file exists it SHALL validate it with `checkRunContract`, and if it does not exist it SHALL record the contract check as skipped with `ok: true`.
- Passing both `--contract` and `--run-id` SHALL fail with exit code 2.
- For stages in `WORK_ITEM_STAGES` (`draft`, `execute`, `address-comments`), it SHALL require `workItemSelectionStatus` to return `ready`. For stages outside `WORK_ITEM_STAGES` (such as `groom` and `review`), it SHALL record the work-item check as skipped with `ok: true`.
- It SHALL print a structured JSON `StagePreflightResult` (`ok`, `stage`, `checks`, `failures`) and SHALL exit 0 only when every check has `ok: true`, exit 1 when any check fails, and exit 2 on invalid CLI arguments.

#### Scenario: Mutating work-item stage passes all preflight checks

- **GIVEN** a valid live constitution, an enforced runtime manifest, a confirmed `local-files` work-item configuration, and a valid frozen run contract naming `draft` writes and ticket `LOCAL-3`
- **WHEN** `stage-preflight.ts draft <repo-root> <runtime-manifest.json> --contract <run-contract.json> --ticket LOCAL-3` runs
- **THEN** all four checks (`constitution`, `mutationGate`, `runContract`, `workItemConfig`) report `status: "passed"` and `ok: true`
- **AND** the command exits 0 with `ok: true` and an empty `failures` list

#### Scenario: Read-only stage passes without work-item configuration

- **GIVEN** a valid live constitution, an unenforced runtime manifest, and a repository with no `.delivery/work-items.json`
- **WHEN** `stage-preflight.ts groom <repo-root> <runtime-manifest.json>` runs
- **THEN** `constitution` and `mutationGate` report `status: "passed"`
- **AND** `runContract` and `workItemConfig` report `status: "skipped"` with `ok: true`
- **AND** the command exits 0 with `ok: true`

#### Scenario: Run-id lookup validates an existing contract and skips when absent

- **GIVEN** a valid live constitution, an enforced runtime manifest, and a confirmed work-item provider
- **WHEN** `stage-preflight.ts execute <repo-root> <runtime-manifest.json> --run-id demo-run --ticket LOCAL-3` runs with no `demo-run.run-contract.json` under the state root
- **THEN** `runContract` reports `status: "skipped"` with `ok: true` and the command exits 0
- **AND** when `demo-run.run-contract.json` exists and omits `LOCAL-3`, `runContract` reports `status: "failed"` and the command exits 1

#### Scenario: Any failing preflight check stops fail-closed

- **WHEN** `stage-preflight.ts` encounters a missing constitution, an unenforced or unknown mutation guard on a mutating stage, an unknown stage, a missing or invalid explicit `--contract` file, a ticket outside the frozen contract, a missing ticket on a ticket-scoped stage with a contract, or a missing or unavailable work-item configuration on a work-item stage
- **THEN** the command prints `StagePreflightResult` with `ok: false` and the failing check named in `failures`
- **AND** the command exits 1

#### Scenario: Conflicting or missing CLI arguments exit with usage error

- **WHEN** `stage-preflight.ts` is called without required positional arguments or with both `--contract` and `--run-id`
- **THEN** it prints a usage error to stderr and exits 2

### Requirement: Stage skills invoke stage-preflight.ts and respect lowered skill size ceilings

`skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, and `skills/groom/SKILL.md` SHALL invoke `stage-preflight.ts` at stage entry with `"${FACTORY_ROOT}/runtime-manifest.json"` while preserving the `SDLC-CONSTITUTION.md` precedence statement and the fail-closed stop rule. `docs/reference.md` and `factory/CONVENTIONS.md` SHALL document `stage-preflight.ts` alongside `conductor-bootstrap.ts`, and `factory/skill-size-ceilings.json` SHALL record the lowered byte ceilings matching the trimmed stage skill files.

#### Scenario: Stage skills and docs enforce stage-preflight.ts within lowered ceilings

- **WHEN** the pack contract and skill-size test suites run
- **THEN** `draft`, `execute`, `address-comments`, and `groom` each invoke `stage-preflight.ts` and preserve `SDLC-CONSTITUTION.md`
- **AND** `docs/reference.md` and `factory/CONVENTIONS.md` document `stage-preflight.ts`
- **AND** `skill-size.ts check` passes with lowered ceilings for the trimmed stage skills

