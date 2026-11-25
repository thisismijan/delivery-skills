## ADDED Requirements

### Requirement: A budget pause resumes after an Approval

When the reconciled status is `[paused: budget]`, a bare key or `/delivery auto <KEY>` SHALL select resume from the ledger once an Approvals line records either a raised ceiling or confirmation to continue. Until that Approval exists, the selected action SHALL wait on the operator. The durable ledger writer SHALL NOT treat `[paused: budget]` as a terminal `[stopped: ...]` status.

#### Scenario: Paused budget waits for the operator
- **WHEN** `/delivery <KEY>` runs and the reconciled status is `[paused: budget]` with no budget Approval since that pause
- **THEN** the selected action waits on the operator
- **AND** the ledger writer is not called to advance the stage

#### Scenario: Approval after a budget pause resumes
- **WHEN** `/delivery auto <KEY>` runs, the status is `[paused: budget]`, and Approvals records a raised ceiling or continuation for that pause
- **THEN** the selected action resumes the next legal step from the ledger
- **AND** the status is no longer left as a terminal stop

#### Scenario: Budget pause is not a never-retry stop
- **WHEN** the reconciled status is `[paused: budget]`
- **THEN** delivery does not apply the `[stopped: <reason>]` never-retry rule
