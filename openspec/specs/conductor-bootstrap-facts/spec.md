# conductor-bootstrap-facts Specification

## Purpose
Give the conductor one scripted bootstrap of next-action, spend snapshot, and run-contract identity at stage entry so Phase 0/1 does not spend model turns rediscovering facts scripts already know.

## Requirements

### Requirement: Bootstrap prints next-action, spend, and contract identity

A conductor bootstrap command SHALL print one structured object for the current run that includes the next-action result, a spend snapshot or an explicit null when budget mode is off, and the frozen run-contract path and hash or null when none exists. It SHALL call the existing next-action, spend, and constitution helpers rather than reimplementing them.

#### Scenario: An active run with contract and budget

- **WHEN** bootstrap runs for a run with a frozen contract and budget mode `report` or `enforce`
- **THEN** the output includes next-action, a spend snapshot, and the contract path and hash

#### Scenario: Budget off yields null spend

- **WHEN** budget mode is `off`
- **THEN** the spend field is null
- **AND** next-action still appears

### Requirement: Stage entry reads bootstrap after ledger reconcile

After the ledger is reconciled in Phase 1, the conductor SHALL run bootstrap once before the next mutating stage. A non-zero bootstrap exit SHALL fail closed. The conductor SHALL NOT invent next-action or contract identity when bootstrap fails.

#### Scenario: Bootstrap failure stops the stage

- **WHEN** bootstrap exits non-zero after ledger reconcile
- **THEN** the conductor stops without starting the mutating stage

#### Scenario: Successful bootstrap is used once per stage entry

- **WHEN** bootstrap exits zero
- **THEN** the conductor uses that output for the stage entry
- **AND** does not re-run bootstrap for every trivial read inside the same stage unless the ledger generation changes
