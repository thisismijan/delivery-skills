## MODIFIED Requirements

### Requirement: Every skill file has a size ceiling
Every `skills/*/SKILL.md` file, every delivery workflow (`skills/delivery/workflows/*.md`), every subagent prompt (`factory/agents/*.md`), every named cold-start invocation load sum (`cold-start:single-step`, `cold-start:auto`, `cold-start:draft`, `cold-start:execute`, `cold-start:review`), and the aggregate frontmatter description byte sum (`frontmatter:descriptions`) SHALL have a recorded ceiling in `factory/skill-size-ceilings.json`. The size check command (`scripts/skill-size.ts check`) and the pack's tests SHALL fail non-zero, naming each offending file or budget key, when any tracked target exceeds its recorded ceiling, lacks a ceiling, has a stale ceiling for a removed target, or is missing a required cold-start constituent file. Raising or updating a ceiling SHALL be an explicit change made with `scripts/skill-size.ts raise <target>`.

#### Scenario: A skill, delivery workflow, subagent prompt, cold-start budget, or frontmatter description sum grows past its ceiling
- **GIVEN** recorded ceilings for skills, delivery workflows, subagent prompts, cold-start load sums (`single-step`, `auto`, `draft`, `execute`, `review`), and `frontmatter:descriptions`
- **WHEN** any tracked file or summed budget exceeds its recorded ceiling and `scripts/skill-size.ts check` runs
- **THEN** the check exits non-zero and names the offending file path or budget key together with its current size, ceiling, and the raise command

#### Scenario: A missing or stale ceiling is reported
- **GIVEN** a newly added tracked file or budget without an entry in `factory/skill-size-ceilings.json`, or a ceiling entry whose tracked target no longer exists
- **WHEN** `scripts/skill-size.ts check` runs
- **THEN** the check exits non-zero and names the untracked target or stale ceiling key

#### Scenario: A deliberate raise updates a file or budget ceiling
- **GIVEN** a tracked skill, delivery workflow, subagent prompt, cold-start budget, or `frontmatter:descriptions` key
- **WHEN** `scripts/skill-size.ts raise <target>` runs for that target
- **THEN** `factory/skill-size-ceilings.json` updates that target's ceiling to its current measured size while leaving all other ceilings unchanged, and `scripts/skill-size.ts check` passes once all targets are within their ceilings

#### Scenario: Fresh install and checkout both pass all locked post-optimization ceilings
- **GIVEN** the repository checkout and a fresh `install.sh` installation into an explicit skills directory
- **WHEN** `scripts/skill-size.ts check`, the factory check and test suites, and the installed delivery contract suite run
- **THEN** every tracked ceiling is locked to its post-optimization byte size, no existing `SKILL.md` ceiling is raised, and all checks and tests pass with zero failures

## ADDED Requirements

### Requirement: Contract suites enforce each skill invariant from one canonical source
Skill and workflow prose contracts SHALL bind to deterministic script exports and single canonical definitions rather than repeating multi-file prose regex assertions across both `factory/scripts/workflow-contracts.test.ts` and `skills/delivery/checks/delivery-specs.test.ts`. Live skill and workflow invariants SHALL live in `skills/delivery/checks/delivery-specs.test.ts` so they run in both checkout and fresh install, while checkout-only doc, runtime, subagent, and provider checks SHALL live in `factory/scripts/workflow-contracts.test.ts`.

#### Scenario: Consolidated contract suites preserve every behavioral invariant
- **GIVEN** the consolidated contract assertions across `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts`
- **WHEN** the full checkout test suite (`bun run check && bun run test`) and the fresh-install contract suite (`installed-contract-suite.test.ts`) run
- **THEN** every normalized forge, coverage check, address-comments draft, human decision brief, parallel fan-out, continuous-delivery boundary, review lens-tier, and run-spend budget invariant is enforced from a single canonical source with zero failures
