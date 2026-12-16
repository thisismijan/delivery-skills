# Spec Delta

## Purpose

Let a runtime manifest advertise how parallel workers are placed, and let the fan-out stop with an explicit capability message instead of guessing.

## ADDED Requirements

### Requirement: A manifest advertises one worker dispatch mode
A runtime manifest MAY advertise an optional `worker.dispatch` capability that names one dispatch mode, `local-worktree` or `remote-worker`. A `remote-worker` entry MAY name a reconciliation adapter, which is a claim and never proof. A manifest without the capability SHALL stay valid and SHALL keep its existing dispatch behaviour.

#### Scenario: A local-worktree declaration is accepted
- **GIVEN** a runtime manifest whose `worker.dispatch` is available with mode `local-worktree`
- **WHEN** the manifest is parsed
- **THEN** it is valid and reports the `local-worktree` dispatch mode

#### Scenario: A malformed dispatch declaration is rejected
- **GIVEN** a manifest with `worker.dispatch` available but no dispatch mode, a reconciliation entry on a `local-worktree` declaration, a dispatch mode on a `worker.dispatch` entry that is not available, or a dispatch mode on another capability
- **WHEN** the manifest is parsed
- **THEN** parsing fails with a message naming the offending field

#### Scenario: An empty or invalid reconciliation entry is rejected
- **GIVEN** a `remote-worker` declaration whose `reconciliation` is empty or whose adapter id is not a valid host id
- **WHEN** the manifest is parsed
- **THEN** parsing fails with a message naming `reconciliation`

#### Scenario: A manifest without the capability stays valid
- **GIVEN** a runtime manifest that does not mention `worker.dispatch`
- **WHEN** the manifest is parsed and the default manifest is built
- **THEN** both are valid and the default manifest lists exactly the core capabilities it listed before

### Requirement: The fan-out gate reports failures without ambiguity
The fan-out gate command SHALL print every decision as one JSON object on stdout and exit 0 for ok, 3 for a capability refusal, 1 for an unusable sandbox, and 2 for a usage error. It SHALL report an unreadable manifest or an unresolvable repository root on stderr only and exit 1.

#### Scenario: An unreadable manifest fails with no decision
- **GIVEN** a manifest path that does not exist or does not parse
- **WHEN** the fan-out gate command runs
- **THEN** it exits 1, prints one message on stderr, and prints nothing on stdout

### Requirement: The fan-out gate selects the dispatch mode from the manifest and sandbox state
Before the first parallel batch, the fan-out gate SHALL return one dispatch decision from the manifest and the sandbox state. A host-managed `local-worktree` declaration with no confirmed sandbox SHALL be accepted without any sandbox configuration. A confirmed and usable sandbox SHALL select `container-sandbox`, a confirmed but unusable sandbox SHALL stop the fan-out, and a manifest with only `agent.dispatch` SHALL select plain `local-worktree` dispatch as before.

#### Scenario: Host-managed same-VM dispatch needs no sandbox
- **GIVEN** a manifest advertising `worker.dispatch` with mode `local-worktree` and no confirmed sandbox
- **WHEN** the fan-out gate runs
- **THEN** the decision is ok with mode `local-worktree`, marked host-dispatched, and carries the capability invocation string unchanged

#### Scenario: A confirmed sandbox keeps container dispatch
- **GIVEN** a confirmed, usable sandbox, with or without a `local-worktree` declaration
- **WHEN** the fan-out gate runs
- **THEN** the decision is ok with mode `container-sandbox`

#### Scenario: A confirmed but unusable sandbox stops the fan-out
- **GIVEN** a confirmed sandbox whose engine or image is missing
- **WHEN** the fan-out gate runs
- **THEN** the decision is not ok, names the sandbox reasons, and exits non-zero without selecting a worktree mode

#### Scenario: A legacy manifest with agent dispatch keeps plain worktrees
- **GIVEN** a manifest that advertises `agent.dispatch`, does not mention `worker.dispatch`, and has no confirmed sandbox
- **WHEN** the fan-out gate runs
- **THEN** the decision is ok with mode `local-worktree` and not marked host-dispatched

#### Scenario: An unavailable dispatch entry counts as absent
- **GIVEN** a manifest whose `worker.dispatch` is not available and that advertises `agent.dispatch`, with no confirmed sandbox
- **WHEN** the fan-out gate runs
- **THEN** the decision is the same as for a manifest that does not mention `worker.dispatch`

#### Scenario: No dispatch capability stops the fan-out
- **GIVEN** a manifest that advertises neither `worker.dispatch` nor `agent.dispatch` and has no confirmed sandbox
- **WHEN** the fan-out gate runs
- **THEN** the decision is not ok, its message contains `no worker dispatch capability` and names `worker.dispatch` and `agent.dispatch`, and the command exits with status 3

### Requirement: Remote worker dispatch fails closed without a verified reconciliation adapter
When the manifest advertises `remote-worker` dispatch without a verified remote reconciliation adapter, the fan-out gate SHALL refuse with an explicit capability message. It SHALL NOT fall back to serial execution, to local worktrees, or to a container sandbox. Only an adapter id in the set shipped and tested with the pack is verified, and no manifest content can verify one.

#### Scenario: Remote dispatch without an adapter fails closed
- **GIVEN** a manifest advertising `worker.dispatch` with mode `remote-worker` and no reconciliation entry
- **WHEN** the fan-out gate runs, even with a usable sandbox or `agent.dispatch` available
- **THEN** the decision is not ok, its message contains `remote-worker dispatch has no verified remote reconciliation adapter` and `does not fall back to serial or local execution`, and the command exits with status 3

#### Scenario: Remote dispatch naming an unverified adapter fails closed
- **GIVEN** a manifest advertising `remote-worker` dispatch that names a reconciliation adapter, with the shipped verified set
- **WHEN** the fan-out gate runs
- **THEN** the decision is not ok, the message names the declared adapter as unverified, and the exit status is the capability refusal status

#### Scenario: Remote dispatch with a verified adapter is selected
- **GIVEN** a manifest advertising `remote-worker` dispatch that names a reconciliation adapter whose id is in the verified set
- **WHEN** the fan-out gate runs
- **THEN** the decision is ok with mode `remote-worker` and names the adapter and the capability invocation

### Requirement: Adapter manifests may carry the worker dispatch capability
The adapter contract SHALL accept an optional `worker.dispatch` entry with its dispatch mode and reconciliation adapter name and SHALL carry it into the generated runtime manifest. An adapter that omits it SHALL stay valid, and an entry with an unknown mode or a misplaced field SHALL be rejected.

#### Scenario: An adapter declares host-managed dispatch
- **GIVEN** an adapter manifest listing every core capability and an available `worker.dispatch` with mode `local-worktree`
- **WHEN** the runtime manifest is generated
- **THEN** the generated manifest advertises `worker.dispatch` with that mode

#### Scenario: A misplaced adapter dispatch field is rejected
- **GIVEN** an adapter manifest whose `worker.dispatch` entry has an unknown `dispatch` value, a `reconciliation` on a `local-worktree` entry, or whose other capability carries a `dispatch` field
- **WHEN** it is validated
- **THEN** validation reports an error naming the field

#### Scenario: An adapter entry the manifest would reject is rejected
- **GIVEN** an adapter manifest whose available `worker.dispatch` has no `dispatch` value, or whose unavailable `worker.dispatch` carries `dispatch` or `reconciliation`
- **WHEN** it is validated
- **THEN** validation reports an error for each, so a generated runtime manifest always parses

#### Scenario: An adapter without the entry stays valid
- **GIVEN** an adapter manifest that lists only the core capabilities
- **WHEN** it is validated
- **THEN** it has no errors
