# Spec Delta

## Purpose

Classify changes by test archetype (`differential`, `property-based`, `end-to-end`, or `example-unit`) during characterization and `/draft`, and enforce the declared archetype in `test-writer` without altering existing characterization pinning behavior.

## ADDED Requirements

### Requirement: Changes are classified by test archetype

`characterize.ts` SHALL deterministically classify a change plan into one or more test archetypes (`differential`, `property-based`, `end-to-end`, or the default `example-unit`), returning structured recommendations with rationale, matched signals, and verification checklist items. Existing `characterize.ts check` output fields, untested-file pinning, yellow-zone pinning, and exit codes SHALL remain backward compatible.

#### Scenario: Migration or behavior-preserving refactor selects differential archetype

- **GIVEN** a change plan describing a migration, replacement, or behavior-preserving refactor
- **WHEN** test-archetype classification evaluates the change
- **THEN** it selects `differential` and requires capturing baseline outputs on representative real inputs before edits and comparing them after edits

#### Scenario: Invariant-heavy module selects property-based archetype

- **GIVEN** a change plan touching a parser, serializer, state machine, router, scheduler, normalizer, matcher, or policy or guard evaluator
- **WHEN** test-archetype classification evaluates the change
- **THEN** it selects `property-based` with invariant verification guidance that uses existing or built-in deterministic generators without auto-installing third-party libraries

#### Scenario: User-facing or contract surface selects end-to-end archetype

- **GIVEN** a change plan declaring a user-facing flow or public API or CLI contract surface
- **WHEN** test-archetype classification evaluates the change
- **THEN** it selects `end-to-end` requiring the real entry point to be exercised on happy path and expected failure cases

#### Scenario: Combined change signals select multiple archetypes in priority order

- **GIVEN** a change plan describing a behavior-preserving refactor of a parser module
- **WHEN** test-archetype classification evaluates the change
- **THEN** it returns both `differential` and `property-based` recommendations with `differential` as primary

#### Scenario: Ordinary feature change keeps backward-compatible characterization

- **GIVEN** an ordinary feature change with no migration, invariant-heavy module, or top-level contract surface signals
- **WHEN** `characterize.ts archetypes` and `characterize.ts check` run
- **THEN** archetype classification returns `example-unit` and `characterize.ts check` preserves existing untested-file and yellow-zone pinning output fields and exit codes

### Requirement: Draft records and test-writer enforces declared test archetypes

`/draft` SHALL classify test archetypes during spec authoring and persist the selected archetype, rationale, and verification checklist in `design.md` and the change's spec scenarios. `test-writer` SHALL honor the declared test archetype from `design.md` and `tasks.md` without auto-installing third-party property-testing libraries.

#### Scenario: Draft records selected test archetypes in design and tasks

- **GIVEN** `/draft` is authoring a change for a migration, invariant-heavy module, or user-visible contract surface
- **WHEN** test seam decision and OpenSpec authoring run
- **THEN** `/draft` runs `characterize.ts archetypes` and records the differential baseline comparison, property-based invariants, or end-to-end entry-point scenarios in `design.md` and spec scenarios

#### Scenario: Test writer enforces declared test archetypes

- **GIVEN** an approved change whose `design.md` declares a `differential`, `property-based`, or `end-to-end` test archetype
- **WHEN** `test-writer` writes tests for the change
- **THEN** it captures pre-edit baseline fixtures for `differential`, writes invariant assertions across varied inputs using existing or built-in generators for `property-based`, and exercises real public entry points for `end-to-end`
