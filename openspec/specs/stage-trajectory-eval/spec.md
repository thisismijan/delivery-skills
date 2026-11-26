# stage-trajectory-eval Specification

## Purpose
Prove critical delivery sequences call the required scripts in order via deterministic trajectory fixtures, catching prompt drift without an LLM judge.

## Requirements

### Requirement: Critical sequences have trajectory fixtures

The pack SHALL keep deterministic trajectory fixtures for at least: freeze before a mutating stage, spend checkpoint before a worktree fan-out, holdout before review publish, and land only through the land gate. Each fixture SHALL list an ordered set of expected script invocations.

#### Scenario: Required fixtures are present

- **WHEN** the trajectory checker lists fixtures
- **THEN** fixtures exist for freeze-before-mutate, spend-before-fan-out, holdout-before-publish, and land-through-gate

### Requirement: Trajectory checks run in the contract suite

The delivery contract suite SHALL run the trajectory checker against recorded or synthetic traces for those fixtures. A missing expected invocation SHALL fail the suite. Trajectory SHALL NOT block a live operator run in this change.

#### Scenario: A missing invocation fails CI

- **WHEN** a synthetic trace omits the spend checkpoint before fan-out
- **THEN** the trajectory checker exits non-zero and names the missing step

#### Scenario: A complete trace passes

- **WHEN** a synthetic trace includes every expected invocation in order for a fixture
- **THEN** the trajectory checker exits zero for that fixture

### Requirement: Fixtures track workflow-mandated scripts

Expected invocations SHALL match scripts the corresponding workflows already name. Changing a fixture without updating the workflow (or the reverse) SHALL fail the contract suite.

#### Scenario: Workflow drops a mandated script

- **WHEN** an allowlisted workflow no longer names a script its trajectory fixture requires
- **THEN** the contract suite fails until workflow and fixture agree
