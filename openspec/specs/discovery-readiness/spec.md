# discovery-readiness Specification

## Purpose

Ensures Stage 0 discovery separates deterministic work from judgment work, checks external build readiness before grooming, and captures pre-change baseline metrics in the one-pager.

## Requirements

### Requirement: Discovery SHALL run a solution-shape check before recommending a direction

Step 4 of the discovery workflow SHALL split each credible direction into deterministic steps (work that plain code, an existing tool or library, or a single pass can do) and judgment steps, and SHALL do so before it recommends one direction. Deterministic steps SHALL go to plain code or an existing capability, and only judgment steps SHALL be left for an agent workflow.

#### Scenario: Directions are split before the recommendation
- **WHEN** discovery compares more than one direction in Step 4
- **THEN** it separates deterministic steps from judgment steps for each direction before it recommends one

### Requirement: Discovery SHALL check external build readiness before the one-pager

The discovery workflow SHALL check, before it writes the one-pager, systems and credentials, a production-mirror test environment, live or snapshot data access, a named business DRI with SME review time, and a security and compliance review path that starts in parallel. It SHALL record each gap under `## Readiness` and SHALL NOT probe external systems.

#### Scenario: Missing prerequisites are recorded
- **WHEN** an idea lacks one or more of the external prerequisites
- **THEN** discovery records each gap under `## Readiness`

#### Scenario: Not ready stops discovery with the missing items named
- **WHEN** a prerequisite is missing and the operator does not accept the gap
- **THEN** discovery stops at `Not ready`, names each missing prerequisite, and gives `/delivery discover <ledger id>` as the command to run once they are met

### Requirement: The discovery one-pager SHALL hold Baseline and Readiness sections

The one-pager template SHALL include `## Baseline` and `## Readiness`. `## Baseline` SHALL hold the current volume, cycle time, error rate, or quality measure, or SHALL record explicitly that it is a gap.

#### Scenario: The one-pager template carries both sections
- **WHEN** discovery writes the one-pager in Step 6
- **THEN** it contains `## Baseline` with a pre-change measure or an explicit gap, and `## Readiness`

#### Scenario: Contract tests pin the discovery readiness rules
- **WHEN** `delivery-specs.test.ts` runs
- **THEN** it fails if the solution-shape check, the external readiness check, the `Not ready` stop, or the `## Baseline` and `## Readiness` sections are removed from `discovery.md`
