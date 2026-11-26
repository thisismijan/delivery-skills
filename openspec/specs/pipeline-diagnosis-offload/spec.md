# pipeline-diagnosis-offload Specification

## Purpose
Diagnose failed pipelines on a standard-tier worker with a bounded return so the conductor does not paste raw job logs into the main session or weaken route decisions.

## Requirements

### Requirement: Failed-pipeline diagnosis runs on a standard-tier worker

When pipeline monitoring reaches a failed open-change or failed default-branch pipeline that needs diagnosis, the factory SHALL dispatch one standard-tier read-only worker with forge evidence paths. It SHALL NOT paste full job logs into the conductor prompt. Still-running and successful pipelines keep the existing wait-or-continue behaviour.

#### Scenario: A failed pipeline gets an offloaded diagnosis

- **WHEN** exact-revision pipeline evidence shows failure and diagnosis is required
- **THEN** one standard-tier diagnosis worker is dispatched with evidence paths
- **AND** the conductor prompt does not include the raw job log body

#### Scenario: A running pipeline does not dispatch diagnosis

- **WHEN** pipeline evidence shows running or pending
- **THEN** no diagnosis worker is dispatched
- **AND** the existing wait-without-polling path applies

### Requirement: Diagnosis hints are advisory; route scripts decide

The diagnosis worker's classification hint SHALL be advisory. `pipeline-route` (or its successor) SHALL remain the authority for retry, fix-forward, escalate, or continue. A malformed or oversized diagnosis return SHALL fail closed as incomplete and SHALL NOT invent a retry.

#### Scenario: Route script overrides a wrong hint

- **WHEN** the worker hints "retry" but the route script classifies a test failure
- **THEN** the route script's decision wins
- **AND** no infrastructure retry runs from the hint alone

#### Scenario: Malformed diagnosis fails closed

- **WHEN** the diagnosis return is missing required envelope fields or exceeds bounds
- **THEN** the run treats diagnosis as incomplete
- **AND** does not retry or fix-forward from that return
