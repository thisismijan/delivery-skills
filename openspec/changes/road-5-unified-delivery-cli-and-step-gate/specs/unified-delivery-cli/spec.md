# Spec Delta

## Purpose

Provide a single `delivery` CLI entrypoint and an atomic `delivery step <stage>` gate that consolidates repeated per-stage preambles into one fail-closed JSON call and materially lowers cold-start prompt budgets.

## ADDED Requirements

### Requirement: Single `delivery` CLI entrypoint without manual `FACTORY_ROOT`
`install.sh` SHALL install an executable `delivery` shim in `${DELIVERY_BIN_DIR:-$HOME/.local/bin}` backed by `_factory/bin/delivery.ts` that resolves its own installed `_factory` root automatically when `FACTORY_ROOT` and `DELIVERY_FACTORY_ROOT` are unset.

#### Scenario: Operator runs `delivery doctor` and `delivery version` without exporting `FACTORY_ROOT`
- **GIVEN** the pack is installed with `./install.sh --skills-dir <dir>` and `DELIVERY_BIN_DIR` is on `PATH` with `FACTORY_ROOT` unset
- **WHEN** the operator runs `delivery version` and `delivery doctor` from a target git repository
- **THEN** both commands locate `_factory` next to the installed skills and exit cleanly with accurate pack and readiness output

### Requirement: Atomic fail-closed `delivery step` stage transition gate
`factory/scripts/step-gate.ts` (`delivery step <stage>`) SHALL execute constitution preflight, mutation gating, frozen run-contract verification, work-item configuration check, level enforcement, spend/budget check, and required model-tier resolution in one call, emitting a single schema-validated JSON payload.

#### Scenario: Healthy mutating stage returns complete transition state in one call
- **GIVEN** a target repository with an enforced mutation guard, valid work-item config, matching frozen run contract, passing budget, and advertised runtime model inventory
- **WHEN** `delivery step execute --ticket ABC-12 --run-id run-1` runs
- **THEN** it exits `0` and outputs one JSON object containing `ok: true`, verified `contract`, `level`, `spend`, and resolved `standard` and `frontier` model identifiers

#### Scenario: Any failed preflight or contract check stops closed with zero side effects
- **GIVEN** a repository with an unenforced mutation guard, a mismatched level word, or a ticket absent from the frozen run contract
- **WHEN** `delivery step execute` runs
- **THEN** it exits `1`, sets `ok: false`, names every failed check in `failures`, and does not start a session dispatch or mutate run state

#### Scenario: Enforced budget ceiling pause returns distinct pause exit code
- **GIVEN** a run with `BUDGET_MODE=enforce` whose recorded spend has reached its approved ceiling
- **WHEN** `delivery step execute` runs
- **THEN** it exits `3` with `spend.gate === "pause"` so the conductor pauses at `[paused: budget]` without crashing or bypassing the ceiling

### Requirement: Reduced cold-start prompt footprint
Replacing multi-command stage preambles with `delivery step` SHALL reduce `cold-start:auto` in `factory/skill-size-ceilings.json` by at least 30% while passing every skill-quality, trajectory, and workflow-contract test.

#### Scenario: Cold-start ceiling drops and all skill checks remain green
- **GIVEN** `skills/delivery/SKILL.md`, `workflows/auto.md`, `skills/draft/SKILL.md`, and `skills/execute/SKILL.md` delegate stage-entry checks to `delivery step`
- **WHEN** `bun run test` runs `skill-size.test.ts`, `skill-quality.test.ts`, and `skills/delivery/checks`
- **THEN** `cold-start:auto` is at least 30% below its prior `69423` ceiling and every test passes
