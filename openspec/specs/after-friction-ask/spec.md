# after-friction-ask Specification

## Purpose
TBD - created by archiving change local-4-sampled-failure-retros-and-after-friction. Update Purpose after archive.

## Requirements

### Requirement: One environment ask after papercut or failed-worker relay

After a papercut is filed or a failed-worker result is relayed, the conductor
SHALL ask once what would have made that easier. The ask SHALL target
environment fixes only and SHALL NOT use the heavy decision brief or
auto-apply an improve candidate.

#### Scenario: Ask once without auto-apply

- **WHEN** a papercut is filed or a failed-worker result is relayed
- **THEN** the conductor asks once about environment ease and does not use the
  heavy decision brief or auto-apply an improve candidate

### Requirement: Recurring-job offer is one sentence and skippable

When the same stage task plainly recurs and the harness supports a recurring
job, the conductor MAY offer that job in one sentence. The offer SHALL be
skippable.

#### Scenario: Recurring offer is short and optional

- **WHEN** the same stage task plainly recurs and the harness supports a
  recurring job
- **THEN** any offer is one sentence and skippable
