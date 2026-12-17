# Spec Delta

## Purpose

Add a fast-track `/delivery quick` workflow for small, reversible daily changes — keeping test-first, lowered-bar, mutation-guard, and holdout guarantees while auto-escalating risky or oversized diffs — plus a structured `/delivery debug` root-cause workflow.

## ADDED Requirements

### Requirement: Deterministic fast-track eligibility and fail-closed auto-escalation
`factory/scripts/quick-gate.ts` SHALL evaluate `<base-sha>...<head-sha>` via `diff-scan.ts` and `.delivery/zones` and SHALL exit `0` only for reversible changes with at most `6` code files, fewer than `400` changed lines, zero sensitive surfaces (`data`, `contract`, `config`, `auth`, `crypto`, `infra`, `dependencies`), zero `oneWay` signals, zero red-zone hits, and zero `loweredBar` hits. Any violation SHALL exit `3` with a structured escalation handoff to full `/delivery`.

#### Scenario: Small reversible utility change passes quick-gate
- **GIVEN** a branch diff modifying 2 source files and 2 test files totaling 85 changed lines with no sensitive surfaces, no red-zone hits, and no lowered-bar hits
- **WHEN** `quick-gate.ts check` runs
- **THEN** it exits `0` with `eligible: true`

#### Scenario: Diff touching auth, config, dependencies, or a red zone auto-escalates
- **GIVEN** a 20-line branch diff that modifies an authentication middleware file or a path marked `red` in `.delivery/zones`
- **WHEN** `quick-gate.ts check` runs
- **THEN** it exits `3` with `eligible: false`, names the blocking surface or red zone, and blocks opening a quick MR until escalated to full `/delivery`

#### Scenario: Diff exceeding contained size limits auto-escalates
- **GIVEN** a reversible branch diff touching 7 code files or 400+ changed lines
- **WHEN** `quick-gate.ts check` runs
- **THEN** it exits `3` with `eligible: false` and prints the full `/delivery` escalation command

### Requirement: Fast-track safety invariants and no auto-land
`/delivery quick` SHALL require an enforced `mutation.guard`, run red/green/lint/typecheck/`bar-guard.ts` and independent frontier holdout review, and SHALL NEVER invoke `forge-provider.ts land` or auto-merge.

#### Scenario: `/delivery quick` stops closed without an enforced mutation guard
- **GIVEN** a runtime manifest whose `mutation.guard` is not `enforced`
- **WHEN** `step-gate.ts` evaluates `quick`
- **THEN** it exits non-zero and refuses to start `/delivery quick`

### Requirement: Read-only structured `/delivery debug` workflow
`/delivery debug <symptom>` SHALL route as a read-only investigation workflow requiring a captured reproduction, ranked hypotheses, one discriminating observation per hypothesis, and an evidence-backed stop after at most 3 disproved hypotheses.

#### Scenario: `/delivery debug` routes without requiring mutation guard or work-item init
- **GIVEN** a repository with no `.delivery/work-items.json` and no enforced mutation guard
- **WHEN** `selectNextAction` evaluates `debug "checkout returns 500 on empty cart"`
- **THEN** it routes to the read-only `debug` workflow cleanly
