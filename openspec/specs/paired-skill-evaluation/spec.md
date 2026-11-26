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
