## ADDED Requirements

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
