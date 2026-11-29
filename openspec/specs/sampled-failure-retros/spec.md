# sampled-failure-retros Specification

## Purpose
TBD - created by archiving change local-4-sampled-failure-retros-and-after-friction. Update Purpose after archive.

## Requirements

### Requirement: Sampling files papercuts or Lessons seeds without installing

When failed or expensive worker journals exist for a run, sampling SHALL be
allowed to file papercuts or Lessons seeds. Sampling SHALL NOT install or edit
the live skill.

#### Scenario: Failed journals may seed papercuts without skill install

- **WHEN** failed or expensive worker journals exist and sampling runs
- **THEN** it may file papercuts or Lessons seeds and does not install or edit
  the live skill
