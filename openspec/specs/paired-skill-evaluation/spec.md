# paired-skill-evaluation Specification

## Purpose
Judges a delivery skill change on repeated, alternating paired runs per arm, with a bounded extension for close calls.

## Requirements

### Requirement: A skill change is judged on repeated alternating runs

The paired evaluation command SHALL accept only evidence with 3 runs per arm,
or 5 after a close call, with the arms alternating which runs first and every
run sharing its controls and its arm's managed tree. It SHALL apply every
quality gate to every run. It SHALL judge utility on the ratio of the arms'
median utilities, and on most runs clearing the 90 percent bar.

#### Scenario: A clear result after three runs per arm

- **GIVEN** three runs per arm whose median ratio is at least 0.05 from the bar and agrees with the run count
- **WHEN** the evaluation runs
- **THEN** it passes or fails without asking for more runs

#### Scenario: A close call extends to five runs and no further

- **GIVEN** three runs per arm whose median ratio is within 0.05 of the bar
- **WHEN** the evaluation runs
- **THEN** it exits 3 and asks for two more runs per arm
- **AND** an evaluation of five runs per arm always decides

#### Scenario: One run per arm is refused

- **GIVEN** evidence with one baseline run and one candidate run
- **WHEN** the evaluation command runs
- **THEN** it exits non-zero without writing a result

#### Scenario: A hard gate fails without extending

- **GIVEN** a close call in which one candidate run has a Critical miss
- **WHEN** the evaluation runs
- **THEN** it fails and names that run

### Requirement: Run-to-run spread is recorded and reported

Every repeated paired evaluation that decides or extends SHALL append its
per-run utilities and decision with a task class. A report SHALL show, per
task class, the largest and median deviation of one run's ratio from its
evaluation's median ratio, how many evaluations the current margin extended,
and a suggested margin. It SHALL NOT change the margin.

#### Scenario: Recorded evaluations

- **GIVEN** three recorded evaluations
- **WHEN** the report runs
- **THEN** it prints each task class's spread, its extension count at 0.05, and a suggested margin

#### Scenario: No evidence

- **GIVEN** no recorded evaluations
- **WHEN** the report runs
- **THEN** it says there is no evidence and suggests nothing

### Requirement: Paired evaluation accepts an optional ablation arm

The paired evaluation command SHALL accept evidence with either two arms (baseline, candidate) or three arms (baseline, candidate, ablation). The ablation arm SHALL be the candidate tree with named sections removed or a declared shorter prose tree. Every arm SHALL face the same hard quality gates. The three-run minimum per arm (five after a close call) SHALL still apply to every arm present.

#### Scenario: Two-arm evidence still works

- **WHEN** evidence has baseline and candidate with three runs each
- **THEN** evaluation proceeds under the existing two-arm rules

#### Scenario: Three-arm evidence runs all gates

- **WHEN** evidence includes baseline, candidate, and ablation with three runs each
- **THEN** every hard gate runs on every ablation run
- **AND** a Critical miss on ablation fails the evaluation

### Requirement: Ablation may win when it ties or beats the candidate

When three arms are present and all hard gates pass, the evaluator SHALL treat ablation as preferred when its median utility is at least the candidate's within the existing decision margin, or higher. It SHALL NOT prefer ablation when hard gates fail or when utility falls below the candidate beyond that margin.

#### Scenario: Ablation ties within margin

- **WHEN** ablation and candidate medians agree within the decision margin and gates pass
- **THEN** the evaluation result marks ablation as preferred or tied-preferred

#### Scenario: Weaker ablation loses

- **WHEN** ablation median utility falls below the candidate beyond the margin
- **THEN** ablation is not preferred
- **AND** the candidate-vs-baseline decision still applies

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
