# paired-skill-evaluation Specification Delta

## ADDED Requirements

### Requirement: Held-out evaluation arm prevents overfitting

The paired evaluation command SHALL accept an optional `heldOut` arm per pair. Every held-out run SHALL clear the 90 percent utility bar, have zero Critical misses, and pass all checks. A held-out regression SHALL fail the candidate even when the targeted arm passed. Plans without a held-out arm SHALL remain valid.

#### Scenario: Held-out arm passes all gates

- **GIVEN** a paired evaluation with a heldOut arm where all runs pass the utility bar, have zero Critical misses, and pass all checks
- **WHEN** the evaluation runs
- **THEN** the candidate is not blocked by the held-out arm

#### Scenario: Held-out regression fails the candidate

- **GIVEN** a paired evaluation with a heldOut arm where a run falls below the 90 percent utility bar
- **WHEN** the evaluation runs
- **THEN** the candidate fails with a clear held-out failure reason
- **AND** the failure occurs even when the targeted task arm passed

#### Scenario: Held-out Critical miss fails the candidate

- **GIVEN** a paired evaluation with a heldOut arm where a run has a Critical miss
- **WHEN** the evaluation runs
- **THEN** the candidate fails

#### Scenario: No held-out arm

- **GIVEN** a paired evaluation without a heldOut arm
- **WHEN** the evaluation runs
- **THEN** the result reports no held-out verdict and existing rules apply

### Requirement: Ground-truth version parity is enforced when active

If any arm sets `groundTruthVersion`, or if `evalCases` is provided, every arm (baseline, candidate, ablation if present, heldOut if present) SHALL carry a matching `groundTruthVersion`. A mismatch SHALL fail closed with `groundTruthVersion mismatch`. A missing version on any arm SHALL fail closed with `missing groundTruthVersion`. Evidence that omits both `groundTruthVersion` and `evalCases` SHALL remain valid.

#### Scenario: Mismatched ground-truth versions

- **GIVEN** baseline with groundTruthVersion "v1" and candidate with "v2"
- **WHEN** the evaluation runs
- **THEN** it fails closed with "groundTruthVersion mismatch"

#### Scenario: One arm missing ground-truth version

- **GIVEN** candidate sets groundTruthVersion but baseline does not
- **WHEN** the evaluation runs
- **THEN** it fails closed with "missing groundTruthVersion"

#### Scenario: No ground-truth version

- **GIVEN** no arm sets groundTruthVersion and no evalCases
- **WHEN** the evaluation runs
- **THEN** existing rules apply without version enforcement

### Requirement: Eval cases require per-case rationale

The paired plan and evidence SHALL accept an optional `evalCases` array of `{ id: string, rationale: string }` entries. Every entry SHALL have a non-empty trimmed `id` (unique) and a non-empty trimmed `rationale`. Empty or missing `rationale` SHALL fail closed with `missing rationale`. Providing `evalCases` SHALL activate `groundTruthVersion` enforcement.

#### Scenario: Valid eval cases

- **GIVEN** evalCases with unique ids and non-empty rationales, and matching groundTruthVersion
- **WHEN** the evaluation runs
- **THEN** the cases are accepted

#### Scenario: Missing rationale

- **GIVEN** an evalCases entry with an empty rationale
- **WHEN** the evaluation runs
- **THEN** it fails closed with "missing rationale"

#### Scenario: Duplicate case ids

- **GIVEN** evalCases with two entries sharing the same id
- **WHEN** the evaluation runs
- **THEN** it fails closed
