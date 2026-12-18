# Proposal: Add prompt-hygiene audit and model-upgrade ablation guidance

## Why

Long-lived skill files (`skills/**/*.md`) and repository instruction files (`CLAUDE.md`, `AGENTS.md`) accumulate uppercase imperative rules (`MUST`, `MUST NOT`, `NEVER`, `ALWAYS`, `IMPORTANT`, `CRITICAL`, `REQUIRED`) written to steer older models. As default models improve across tier upgrades, duplicated or rationale-free uppercase imperatives cause over-triggering and brittle behavior, especially when deterministic hooks or scripts already enforce the same constraint. Maintainers need a deterministic, read-only prompt-hygiene audit paired with ablation guidance in the `retro` and `improve` workflows whenever `.delivery/routing/model-inventory.json` records a default model-tier upgrade.

## What Changes

- Extend `factory/scripts/skill-quality.ts` with a deterministic, advisory prompt-hygiene audit function (`auditPromptHygiene`) and CLI subcommand (`bun factory/scripts/skill-quality.ts hygiene [repo-root] [--files <path>...]`).
- Scan markdown skill files (`skills/**/*.md`) and optional repository instruction files (`CLAUDE.md`, `AGENTS.md`, or explicit `--files`) outside fenced code blocks for uppercase imperative rules (`MUST`, `MUST NOT`, `NEVER`, `ALWAYS`, `IMPORTANT`, `CRITICAL`, `REQUIRED`).
- Classify each imperative line into `hook-enforced` (matching known deterministic guards in `commit-guard.ts`, `bar-guard.ts`, `step-gate.ts`, `verify-ticket.ts`, `brief-lint.ts`, `sdlc-constitution.ts`, `ledger-store.ts`, or `skill-quality.ts`), `deterministically-enforceable`, or `judgement`, check for inline rationale, and emit deterministic advisory JSON (`duplicate-without-rationale`, `enforceable-in-code`, `judgement-missing-rationale`) without changing `skill-quality.ts check` exit codes.
- Update `skills/delivery/workflows/retro.md`, `skills/delivery/workflows/improve.md`, and `openspec/specs/stage-skill-quality/spec.md` to check `.delivery/routing/model-inventory.json` for default model-tier upgrades, run `skill-quality.ts hygiene` read-only, and evaluate prose reductions through `improve.md`'s existing ablation arm without weakening safety floors or exceeding existing size ceilings.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `stage-skill-quality`: Add an advisory prompt-hygiene audit subcommand and model-upgrade ablation guidance while preserving all existing workflow quality gates and size ceilings.

## Impact

- Extends `factory/scripts/skill-quality.ts` and `factory/scripts/skill-quality.test.ts` with `auditPromptHygiene` and the `hygiene` subcommand.
- Updates `skills/delivery/workflows/improve.md`, `skills/delivery/workflows/retro.md`, `skills/delivery/checks/delivery-specs.test.ts`, and `openspec/specs/stage-skill-quality/spec.md` while keeping `factory/skill-size-ceilings.json` unchanged.
- Adds OpenSpec change artifacts under `openspec/changes/local-13-prompt-hygiene-audit`.
- Zero new runtime dependencies and no changes to existing `skill-quality.ts check` exit codes.

## Out of Scope

- Rewriting `skills/delivery/SDLC-CONSTITUTION.md` commandments.
- Automatically editing target repository `CLAUDE.md` or `AGENTS.md` files.
- Turning advisory prompt-hygiene findings into hard blockers on existing passing skills.
