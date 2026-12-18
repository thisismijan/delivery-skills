# Spec Delta

## Purpose

Extend `stage-skill-quality` with an advisory, deterministic prompt-hygiene audit for uppercase imperative rules across skills and optional repository instruction files, paired with model-upgrade ablation guidance in `retro` and `improve`.

## ADDED Requirements

### Requirement: Advisory prompt-hygiene audit classifies uppercase imperative rules

`factory/scripts/skill-quality.ts` SHALL provide an `auditPromptHygiene` function and `hygiene [repo-root] [--files <path>...]` CLI subcommand that scans markdown skill files (`skills/**/*.md`) and optional repository instruction files (`CLAUDE.md`, `AGENTS.md`, or explicitly provided `--files`) outside fenced code blocks for uppercase imperative rules (`MUST`, `MUST NOT`, `NEVER`, `ALWAYS`, `IMPORTANT`, `CRITICAL`, `REQUIRED`). Each imperative line SHALL be deterministically classified as `hook-enforced`, `deterministically-enforceable`, or `judgement`, checked for inline rationale, and emitted in structured deterministic JSON (`{ ok: true, scannedFiles, totalImperatives, counts: { hookEnforced, deterministicallyEnforceable, judgement }, findings }`). Advisory hygiene findings SHALL NEVER cause `skill-quality.ts check` or `skill-quality.ts hygiene` to exit non-zero on valid inputs.

#### Scenario: Hook-enforced duplicate without rationale is flagged while justified rule is clean

- **GIVEN** a markdown skill or instruction file containing an uppercase imperative rule repeating a known deterministic guard (such as `commit-guard.ts`, `bar-guard.ts`, `step-gate.ts`, `verify-ticket.ts`, `brief-lint.ts`, `sdlc-constitution.ts`, `ledger-store.ts`, or `skill-quality.ts`)
- **WHEN** `auditPromptHygiene` or `skill-quality.ts hygiene` runs
- **THEN** the line is classified as `hook-enforced` naming the backing guard
- **AND** it emits a `duplicate-without-rationale` finding when no inline rationale is present, and no finding when an inline rationale explains why

#### Scenario: Deterministically enforceable prose rule is flagged as enforceable-in-code

- **GIVEN** a markdown file containing an uppercase imperative rule describing a mechanically checkable constraint (formatting, linting, file size, path bounds, schema/JSON validity, exit codes, git naming, or forbidden strings)
- **WHEN** `auditPromptHygiene` runs
- **THEN** the line is classified as `deterministically-enforceable` and emits an `enforceable-in-code` advisory finding

#### Scenario: Judgement rule missing rationale is flagged while fenced code blocks are ignored

- **GIVEN** a markdown file containing a judgement uppercase imperative without rationale, a judgement uppercase imperative with rationale, and uppercase imperatives inside fenced code blocks
- **WHEN** `auditPromptHygiene` runs
- **THEN** lines inside fenced code blocks are ignored
- **AND** the rationale-free judgement line emits `judgement-missing-rationale` while the justified judgement line emits no finding

#### Scenario: Existing workflow quality check remains green and backward compatible

- **GIVEN** the delivery skill pack passing existing contract checks
- **WHEN** `skill-quality.ts check` and `skill-quality.ts hygiene` run
- **THEN** `skill-quality.ts check` exits `0` with unchanged semantics
- **AND** `skill-quality.ts hygiene` exits `0` and emits deterministic JSON output

### Requirement: Model-upgrade ablation guidance in retro and improve workflows

When `.delivery/routing/model-inventory.json` records a default model-tier upgrade, `skills/delivery/workflows/retro.md` and `skills/delivery/workflows/improve.md` SHALL direct the maintainer to run `skill-quality.ts hygiene` read-only and evaluate prose reductions through `improve.md`'s existing ablation arm without weakening safety floors or exceeding recorded skill size ceilings.

#### Scenario: Retro and improve recommend ablation evaluation on model-tier upgrades

- **GIVEN** a model-tier upgrade recorded in `.delivery/routing/model-inventory.json`
- **WHEN** `skills/delivery/workflows/retro.md` and `skills/delivery/workflows/improve.md` are inspected by the contract suite
- **THEN** both workflows reference `.delivery/routing/model-inventory.json`, `skill-quality.ts hygiene`, and evaluating prose reductions via the ablation arm without weakening safety floors
- **AND** both workflows remain within their recorded byte ceilings in `factory/skill-size-ceilings.json`
