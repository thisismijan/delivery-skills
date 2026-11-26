# worker-result-bounds Specification

## Purpose
Keep bulky worker and advisory-lens output out of the conductor context by requiring a size-capped structured return and artifact paths for overflow.

## Requirements

### Requirement: Advisory worker returns use a bounded envelope

Research, CI-diagnosis, and other advisory worker returns SHALL use a structured envelope with `summary`, `facts`, `evidencePaths`, and `truncated`. `summary` SHALL be at most 2 KiB. The full envelope JSON SHALL be at most 8 KiB. Gating verdict schemas already listed for stage decisions are unchanged by this bound.

#### Scenario: A fitting envelope is accepted

- **WHEN** an advisory worker returns an envelope within the size caps with required fields
- **THEN** the parent accepts it as the worker result

#### Scenario: An oversized envelope fails closed

- **WHEN** an advisory worker return exceeds the summary or total JSON cap
- **THEN** the parent treats the result as incomplete
- **AND** does not treat the oversized body as agreement or diagnosis

### Requirement: Truncation requires evidence paths

When `truncated` is true, `evidencePaths` SHALL list at least one path under the run state root or worker journal where the full material was written. The parent SHALL NOT reconstruct overflow from conversation memory.

#### Scenario: Truncated without paths fails

- **WHEN** `truncated` is true and `evidencePaths` is empty
- **THEN** the result is incomplete and fail closed

#### Scenario: Truncated with artifact paths is usable

- **WHEN** `truncated` is true and `evidencePaths` names written artifacts
- **THEN** the parent may continue using `summary` and `facts` and MUST read those paths for detail
