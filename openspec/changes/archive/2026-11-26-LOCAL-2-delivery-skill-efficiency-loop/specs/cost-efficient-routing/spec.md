## ADDED Requirements

### Requirement: Pipeline diagnosis offload is live efficiency, not profiling

Failed-pipeline diagnosis on a standard-tier worker SHALL run whether or not diagnostic routing profiling is enabled. Enabling or disabling `routingProfiling` SHALL NOT skip that diagnosis, change frontier holdout, or weaken any quality gate. Diagnosis offload SHALL NOT dispatch a catalogue fast model that is not live.

#### Scenario: Profiling off still diagnoses failures

- **WHEN** `routingProfiling` is `off` and a pipeline failure needs diagnosis
- **THEN** the standard-tier diagnosis worker still runs
- **AND** no profile controller is started by that diagnosis alone

#### Scenario: Holdout stays frontier

- **WHEN** pipeline diagnosis offload runs in the same run as a holdout review
- **THEN** the holdout reviewer remains the frontier holdout path
- **AND** diagnosis does not replace it
