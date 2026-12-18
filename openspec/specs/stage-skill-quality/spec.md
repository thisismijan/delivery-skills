# stage-skill-quality Specification

## Purpose
Keep delivery stage workflows verifiable: numbered steps with a soft check, and an error-recovery table that names a real fix instead of a blind retry.

## Requirements

### Requirement: Critical stage workflows carry numbered soft-verified steps

Each workflow on the skill-quality allowlist SHALL use numbered steps. Each step SHALL state one objective and a soft verify (a command, script, or explicit check of its result) before the next step proceeds.

#### Scenario: An allowlisted workflow with numbered soft-verified steps passes

- **WHEN** the skill-quality check runs on an allowlisted workflow whose steps are numbered and each names a soft verify
- **THEN** the check exits zero for that file

#### Scenario: A missing soft verify fails the check

- **WHEN** an allowlisted workflow has a numbered step with no soft verify
- **THEN** the skill-quality check exits non-zero and names that step

### Requirement: Critical stage workflows carry an error-recovery table

Each allowlisted workflow SHALL include an error-recovery section whose rows map a failure to a concrete fix. A row whose only fix is "try again" (case-insensitive) SHALL fail the check.

#### Scenario: A concrete recovery table passes

- **WHEN** an allowlisted workflow maps each listed failure to a named script, command, or escalate path
- **THEN** the skill-quality check exits zero for that recovery section

#### Scenario: Bare try-again fails

- **WHEN** an allowlisted workflow recovery row's fix is only "try again"
- **THEN** the skill-quality check exits non-zero and names that row

### Requirement: The quality check is enforced in the contract suite

The pack's delivery contract suite SHALL run the skill-quality check for every allowlisted workflow. A failure SHALL fail the suite. Raising or shrinking the allowlist SHALL be an explicit change.

#### Scenario: Contract suite covers the allowlist

- **WHEN** the delivery contract suite runs
- **THEN** every allowlisted workflow is checked
- **AND** a planted missing recovery table fails the suite

### Requirement: Advisory prompt-hygiene audit classifies uppercase imperative rules

`factory/scripts/skill-quality.ts` SHALL provide `auditPromptHygiene` and a `hygiene [repo-root] [--files <path>...]` CLI subcommand that scans markdown skill files (`skills/**/*.md`) and optional repository instruction files (`CLAUDE.md`, `AGENTS.md`, or explicit `--files`) outside fenced code blocks for uppercase imperative rules (`MUST`, `MUST NOT`, `NEVER`, `ALWAYS`, `IMPORTANT`, `CRITICAL`, `REQUIRED`). Each imperative line SHALL be classified into `hook-enforced`, `deterministically-enforceable`, or `judgement`, checked for inline rationale, and emitted as deterministic advisory JSON (`{ ok: true, scannedFiles, totalImperatives, counts: { hookEnforced, deterministicallyEnforceable, judgement }, findings }`). Advisory hygiene findings SHALL NEVER cause `skill-quality.ts check` or `skill-quality.ts hygiene` to exit non-zero on valid inputs.

#### Scenario: Hook-enforced duplicates, deterministically enforceable prose, and judgement rules are classified deterministically

- **WHEN** `skill-quality.ts hygiene` runs on markdown files containing uppercase imperative rules
- **THEN** `hook-enforced` lines without rationale emit `duplicate-without-rationale` naming the backing guard
- **AND** `deterministically-enforceable` lines emit `enforceable-in-code`
- **AND** `judgement` lines without rationale emit `judgement-missing-rationale`
- **AND** fenced code blocks are ignored and `skill-quality.ts check` remains green

### Requirement: Model-upgrade ablation guidance in retro and improve workflows

When `.delivery/routing/model-inventory.json` records a default model-tier upgrade, `skills/delivery/workflows/retro.md` and `skills/delivery/workflows/improve.md` SHALL recommend running `skill-quality.ts hygiene` read-only and evaluating prose reductions through `improve.md`'s existing ablation arm without weakening safety floors or exceeding recorded skill size ceilings.

#### Scenario: Retro and improve document model-upgrade prompt-hygiene ablation

- **WHEN** `skills/delivery/workflows/retro.md` and `skills/delivery/workflows/improve.md` are checked by the delivery contract suite
- **THEN** both workflows reference `.delivery/routing/model-inventory.json`, `skill-quality.ts hygiene`, and evaluating prose reductions via the ablation arm without weakening safety floors
- **AND** both workflows stay within their ceilings in `factory/skill-size-ceilings.json`
