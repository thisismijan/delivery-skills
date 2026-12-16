# Spec Delta

## Purpose

Make a retry of execute update the one change for a ticket branch instead of opening a second pull request, including on hosts that register the pull requests their own tool opens.

## ADDED Requirements

### Requirement: An existing open change is found and updated
Execute and re-entry SHALL reconcile change publication before creating a change. When an open change already exists for the ticket branch, the reconciliation SHALL answer `update` with that change ref and SHALL NOT answer `create`.

#### Scenario: An open change on the ticket branch is updated
- **GIVEN** a forge lookup that finds one open change whose source branch is the ticket branch
- **WHEN** change publication is reconciled
- **THEN** the answer is `update` with that change ref, and never `create`

#### Scenario: A registered change given by its URL is the open change
- **GIVEN** a forge lookup that finds one open change on the ticket branch and a host that registered that change by its URL, or by its ref in another written form such as `!97`
- **WHEN** change publication is reconciled
- **THEN** the answer is `update` with that change ref

#### Scenario: No change exists so one is created
- **GIVEN** a forge lookup that finds no change for the ticket branch and no change the host registered
- **WHEN** change publication is reconciled
- **THEN** the answer is `create`

#### Scenario: Changes on other branches and closed changes are ignored
- **GIVEN** a forge lookup whose only changes belong to other branches or are closed or merged, and no change the host registered
- **WHEN** change publication is reconciled
- **THEN** the answer is `create`

### Requirement: Reconciliation never opens a second change
When the host reports a change it registered for the ticket branch that is not the open change found by the lookup, or when more than one open change exists for the branch, the reconciliation SHALL answer `escalate` with a plain reason and SHALL NOT answer `create`.

#### Scenario: A registered change that is not open escalates
- **GIVEN** a host that registered a change for the ticket branch, and a forge lookup that finds no open change for the branch
- **WHEN** change publication is reconciled
- **THEN** the answer is `escalate` and not `create`

#### Scenario: A registered change that differs from the open change escalates
- **GIVEN** a registered change ref and an open change on the branch with another ref
- **WHEN** change publication is reconciled
- **THEN** the answer is `escalate`

#### Scenario: Several open changes escalate
- **GIVEN** a forge lookup that finds two open changes for the ticket branch
- **WHEN** change publication is reconciled
- **THEN** the answer is `escalate`

#### Scenario: An update carries the draft flag
- **GIVEN** a forge lookup that finds one open change that is not a draft
- **WHEN** change publication is reconciled
- **THEN** the answer is `update` with that change ref and a draft flag of false

### Requirement: The reconciliation command fails closed
The reconciliation command SHALL read its input from a file, print the decision as JSON, exit 0 for `create` and `update`, exit 3 for `escalate`, and exit 1 for input it cannot read or validate.

#### Scenario: The command prints the decision and its exit code
- **GIVEN** an input file for each decision and an input file that is not valid
- **WHEN** the reconciliation command runs on each
- **THEN** it exits 0 for create and update, 3 for escalate, and 1 for the invalid input

### Requirement: The execute workflow runs the reconciliation before it creates a change
The execute stage and its re-entry reference SHALL tell the agent to run the reconciliation on every host after a fresh forge lookup that follows the push, to update the existing change on an `update` answer without creating one and without changing its draft state, to stop on `escalate`, and to create a change only on `create`. At re-entry the agent SHALL NOT push before the holdout review approves.

#### Scenario: Execute and re-entry name the reconciliation
- **GIVEN** the execute skill and its re-entry reference
- **WHEN** the workflow text is read
- **THEN** both name the exact reconciliation command and its three answers, and the skill keeps its pointer to the re-entry reference
