# stage-skill-quality Specification

## Purpose
Keep delivery stage workflows verifiable: numbered steps with a soft check, and an error-recovery table that names a real fix instead of a blind retry.

## Requirements

### Requirement: Critical stage workflows carry numbered soft-verified steps

Each workflow on the skill-quality allowlist SHALL use numbered steps. Each step SHALL state one objective and a soft verify (a command, script, or explicit check of its result) before the next step proceeds.

#### Scenario: An allowlisted workflow with numbered soft-verified steps passes

- **WHEN** the skill-quality check runs on an allowlisted workflow whose steps are numbered and each names a soft verify
- **THEN** the check exits zero for that file

#### Scenario: A missing soft verify fails the check

- **WHEN** an allowlisted workflow has a numbered step with no soft verify
- **THEN** the skill-quality check exits non-zero and names that step

### Requirement: Critical stage workflows carry an error-recovery table

Each allowlisted workflow SHALL include an error-recovery section whose rows map a failure to a concrete fix. A row whose only fix is "try again" (case-insensitive) SHALL fail the check.

#### Scenario: A concrete recovery table passes

- **WHEN** an allowlisted workflow maps each listed failure to a named script, command, or escalate path
- **THEN** the skill-quality check exits zero for that recovery section

#### Scenario: Bare try-again fails

- **WHEN** an allowlisted workflow recovery row's fix is only "try again"
- **THEN** the skill-quality check exits non-zero and names that row

### Requirement: The quality check is enforced in the contract suite

The pack's delivery contract suite SHALL run the skill-quality check for every allowlisted workflow. A failure SHALL fail the suite. Raising or shrinking the allowlist SHALL be an explicit change.

#### Scenario: Contract suite covers the allowlist

- **WHEN** the delivery contract suite runs
- **THEN** every allowlisted workflow is checked
- **AND** a planted missing recovery table fails the suite
