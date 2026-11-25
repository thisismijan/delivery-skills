## ADDED Requirements

### Requirement: Run-spend usage capture is independent of routing profiling

Run-spend usage capture SHALL run for every stage worker and worktree dispatch whenever budget mode is `report` or `enforce`, even when diagnostic `routingProfiling` is `off`. Enabling spend capture SHALL NOT enable the profile controller, change live model selection, or weaken any quality gate. Turning `routingProfiling` to `always` SHALL NOT be required for the run spend accumulator to receive usage.

#### Scenario: Profiling off still records spend usage
- **WHEN** `routingProfiling` is `off` and `budgetMode` is `report` or `enforce`
- **THEN** finished workers append usage to the run spend accumulator
- **AND** no diagnostic profile controller runs

#### Scenario: Profiling always does not replace spend capture
- **WHEN** `routingProfiling` is `always` and `budgetMode` is `report` or `enforce`
- **THEN** shadow-routing evidence is recorded as before
- **AND** the same worker usage is also appended to the run spend accumulator

#### Scenario: Budget off leaves profiling unchanged
- **WHEN** `budgetMode` is `off` and `routingProfiling` is `off`
- **THEN** neither the profile controller nor spend gating runs
