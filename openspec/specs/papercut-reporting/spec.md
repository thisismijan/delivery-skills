# papercut-reporting Specification

## Purpose
Capture structured in-run friction reports so retro and improve can learn without waiting for a full accepted lesson cycle or inventing tracker tickets.

## Requirements

### Requirement: A run stores papercuts under its state root

A delivery run SHALL persist papercut reports only under the ledger state root for that run. Each report SHALL include `id`, UTC `at`, `stage`, `scriptOrSkill`, `tried`, `expected`, `actual`, `suggestedFix`, and `severity` (`friction` | `bug` | `docs`). Reports SHALL be append-only. They SHALL NOT be written beside the installed skill.

#### Scenario: A papercut is filed during a stage

- **WHEN** a stage files a papercut for the current run
- **THEN** a report with every required field exists under that run's state-root papercut store
- **AND** the installed skill directory is unchanged

#### Scenario: A concurrent clobber is refused

- **WHEN** a papercut write would overwrite an existing report id
- **THEN** the write fails closed
- **AND** earlier reports remain unchanged

### Requirement: Papercuts never open tracker or forge items by themselves

Filing a papercut SHALL NOT create a work item, merge request, or forge note. A Decisions line or rollup in the ledger MAY point at the report. Operator-approved improve or ordinary tickets remain the only paths that change the skill or tracker.

#### Scenario: Filing leaves remote systems untouched

- **WHEN** a papercut is filed
- **THEN** no work-item or forge create operation runs as a result of that file alone

### Requirement: Stages file after recovery fails once

A stage that hits unexpected or repeated friction SHALL follow its error-recovery table once, then file a papercut before a second blind retry of the same failed action. Ordinary first-recovery success SHALL NOT require a papercut.

#### Scenario: Second blind retry is blocked until a papercut exists

- **WHEN** the documented recovery for a failure has already been applied once and the same failure remains
- **THEN** the stage files a papercut before retrying that action again

#### Scenario: First recovery success needs no papercut

- **WHEN** the documented recovery fixes the failure on the first try
- **THEN** the stage continues without filing a papercut
