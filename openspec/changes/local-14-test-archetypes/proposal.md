# Proposal: Add differential and property-based test archetypes to draft and test-writer

## Why

Example-based unit tests alone often miss regressions during migrations, behavior-preserving refactors, and invariant-heavy changes because an agent can write assertions that mirror its own bugs. Guiding characterization, `/draft`, and `test-writer` to select and enforce `differential`, `property-based`, or `end-to-end` test archetypes by change shape strengthens verification across every host without adding dependencies or weakening existing characterization gates.

## What Changes

- Extend `factory/scripts/characterize.ts` with deterministic test-archetype classification (`classifyTestArchetypes`, `classifyChangeArchetypes`, and the `archetypes <repoRoot> <changeDir>` CLI subcommand) while keeping all existing `check` CLI output fields, untested-file pinning, yellow-zone pinning, and exit codes 100% backward compatible.
- Update `skills/draft/SKILL.md` and `skills/draft/reference/spec-authoring-cases.md` so `/draft` runs test-archetype classification and persists selected archetypes, rationale, and verification checklists in `design.md` and spec scenarios (`tasks.md`).
- Update `factory/agents/test-writer.md` so `test-writer` enforces the declared test archetype (`differential` baseline capture before edits, `property-based` invariants using existing or built-in deterministic generators without auto-installing new packages, and `end-to-end` real entry-point tests).
- Extend `openspec/specs/test-gate/spec.md` with test-archetype classification, drafting, and enforcement requirements.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `test-gate`: Add deterministic test-archetype classification (`differential`, `property-based`, `end-to-end`, and default `example-unit`), `/draft` recording, and `test-writer` enforcement while preserving existing characterization pinning behavior.

## Impact

- `factory/scripts/characterize.ts`, `factory/scripts/characterize.test.ts`, `skills/draft/SKILL.md`, `skills/draft/reference/spec-authoring-cases.md`, `factory/agents/test-writer.md`, `factory/skill-size-ceilings.json`, and `openspec/specs/test-gate/spec.md`.
- Zero new runtime dependencies and no changes to existing `characterize.ts check` JSON schema or exit codes.

## Out of Scope

- Installing third-party property-testing libraries automatically into target repositories.
- Changing mutation-boundary hooks or CI runner configurations.
- Removing existing characterization or coverage gates.
