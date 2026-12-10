# generic-skill-packaging

## Purpose

Defines a host-independent installation surface for the skill pack while keeping product-specific setup in optional adapters.
## Requirements
### Requirement: Generic installation targets an explicit directory
The installer SHALL support installing the skills and runtime into an operator-supplied destination without inferring a named host.

#### Scenario: Explicit destination is writable
- **WHEN** the operator supplies a writable skills directory
- **THEN** the installer places the generic skills and runtime there and reports the resulting paths

#### Scenario: Destination is not writable
- **WHEN** the supplied destination cannot be written
- **THEN** the installer fails without partially replacing an existing installation

### Requirement: Host adapters are optional
Host-specific paths, hooks, commands, and configuration SHALL live outside the generic core and SHALL be selected explicitly.

#### Scenario: Generic install omits adapters
- **WHEN** the operator installs only the generic pack
- **THEN** no host-specific configuration or product name is required

#### Scenario: Adapter is selected
- **WHEN** the operator selects an available adapter
- **THEN** that adapter may add native setup without changing generic core files

### Requirement: Generic files stay vendor neutral
Human-facing generic files under the core packaging boundary MUST NOT name an LLM vendor, agent host, forge, or tracker product.

#### Scenario: Portability contract test scans core files
- **WHEN** the repository test suite scans the generic packaging boundary
- **THEN** it fails on a forbidden product name

### Requirement: Installation preserves user state
Reinstalling the pack MUST preserve target-repository run state and MUST replace only files recorded as managed by the installer.

#### Scenario: Existing state and unmanaged files are present
- **WHEN** the generic installer updates a destination
- **THEN** it preserves unmanaged files and all target-repository delivery state

### Requirement: Concurrent installs do not race dependency preparation
The installer SHALL serialize preparation and copying of the shared Bun dependency tree while allowing each destination to activate independently.

#### Scenario: Two hosts install from one checkout
- **WHEN** two installer processes start against different skills directories at the same time
- **THEN** both complete without package-link collisions or partial destinations

### Requirement: The delivery contract suite runs from an installed skill
The delivery contract suite SHALL pass from a fresh `install.sh` into a skills
directory. Tests SHALL read factory scripts from `factory/` in a checkout or
`_factory/` in an install. A test group that needs a file only a checkout has
SHALL be skipped from an install, with the reason in the skipped test's name.

#### Scenario: Fresh install
- **WHEN** the suite runs inside a fresh install
- **THEN** it reports zero failures and zero errors

#### Scenario: Checkout-only group
- **WHEN** a group needs `README.md`, `factory/`, or `adapters/` and runs from an install
- **THEN** it is skipped and its name says it needs a delivery-skills checkout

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

### Requirement: The Cursor plugin runs judging agents read-only

The Cursor plugin install SHALL carry the pack's skills, runtime, and one agent
per factory agent. It SHALL declare `readonly: true` for every agent whose
declared tools cannot write files or run commands. The runtime SHALL dispatch
a host-provided subagent by the named agent's exact name. The existing install
SHALL keep working.

#### Scenario: The holdout reviewer under the plugin

- **GIVEN** the plugin installed
- **WHEN** a skill dispatches the holdout reviewer
- **THEN** Cursor runs the plugin's `holdout-reviewer` agent, which is declared read-only

#### Scenario: Writing agents stay writable

- **GIVEN** the plugin installed
- **WHEN** the test writer or implementer is dispatched
- **THEN** its agent is not declared read-only

#### Scenario: The plain install

- **GIVEN** the existing Cursor install
- **WHEN** it runs
- **THEN** it installs the same skills and runtime as before

### Requirement: Doctor reports a stale Cursor plugin

When the factory runs from a Cursor plugin install, `/delivery doctor` SHALL
compare the plugin's agents and stage-skill markings with what the plugin build
writes from that factory. It SHALL report a setup item naming each difference
and the reinstall command. A plain install SHALL get no plugin check.

#### Scenario: A judge left writable

- **GIVEN** a plugin whose holdout-reviewer agent lacks `readonly: true`
- **WHEN** doctor runs
- **THEN** it reports a setup item naming that agent and `adapters/cursor/install-plugin.sh`

#### Scenario: A matching plugin

- **GIVEN** a plugin built from the installed factory
- **WHEN** doctor runs
- **THEN** the plugin check is ready

#### Scenario: A plain install

- **GIVEN** a plain install
- **WHEN** doctor runs
- **THEN** no plugin check appears

### Requirement: Claude Code runs the factory agents natively

The Claude Code adapter SHALL install every factory agent as a native subagent
that keeps its declared tools. It SHALL replace only agents it installed and
SHALL NOT replace an agent of the same name that it did not install.

#### Scenario: The holdout reviewer under Claude Code

- **GIVEN** the Claude Code adapter installed
- **WHEN** a skill dispatches the holdout reviewer
- **THEN** the host runs the native `holdout-reviewer` agent with tools Read, Grep, and Glob only

#### Scenario: An unmanaged agent

- **GIVEN** an agent the pack did not install, with another name
- **WHEN** the adapter reinstalls
- **THEN** that agent is unchanged

### Requirement: Skill reference pointers resolve and stage-skill references avoid trivial sub-1-KB files
Every `reference/<name>.md` pointer inside any `skills/*/SKILL.md` file SHALL resolve to an existing file in that skill's `reference/` directory. Every file under a stage skill's `reference/` directory (`skills/draft/reference/`, `skills/execute/reference/`, `skills/address-comments/reference/`, `skills/code-review-max/reference/`, and `skills/groom/reference/`) SHALL be referenced by its parent `SKILL.md` and SHALL be at least 1,024 bytes so trivial single-rule notes live inline in their parent skill and related rare branches live together in cohesive per-skill reference files.

#### Scenario: Every skill reference pointer resolves cleanly
- **GIVEN** every `reference/<name>.md` pointer across all `skills/*/SKILL.md` files
- **WHEN** the pack contract suite checks pointer resolution
- **THEN** every pointer resolves to an existing file in that skill's `reference/` directory with zero broken pointers

#### Scenario: Stage-skill reference files meet the 1 KB floor and have no orphans
- **GIVEN** every file under `skills/draft/reference/`, `skills/execute/reference/`, `skills/address-comments/reference/`, `skills/code-review-max/reference/`, and `skills/groom/reference/`
- **WHEN** the pack contract suite inspects the stage-skill reference layout
- **THEN** every file is at least 1,024 bytes, every file is referenced by its parent `SKILL.md`, and every per-skill behavioral contract (including inlined single-rule notes and consolidated rare-branch sections) passes

#### Scenario: Lowered skill size ceilings enforce the post-rebalance sizes
- **GIVEN** the updated `skills/*/SKILL.md` files and `factory/skill-size-ceilings.json`
- **WHEN** the skill size check and pack test suite run
- **THEN** every `SKILL.md` fits within its lowered recorded ceiling in `factory/skill-size-ceilings.json`

### Requirement: Contract suites enforce each skill invariant from one canonical source
Skill and workflow prose contracts SHALL bind to deterministic script exports and single canonical definitions rather than repeating multi-file prose regex assertions across both `factory/scripts/workflow-contracts.test.ts` and `skills/delivery/checks/delivery-specs.test.ts`. Live skill and workflow invariants SHALL live in `skills/delivery/checks/delivery-specs.test.ts` so they run in both checkout and fresh install, while checkout-only doc, runtime, subagent, and provider checks SHALL live in `factory/scripts/workflow-contracts.test.ts`.

#### Scenario: Consolidated contract suites preserve every behavioral invariant
- **GIVEN** the consolidated contract assertions across `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts`
- **WHEN** the full checkout test suite (`bun run check && bun run test`) and the fresh-install contract suite (`installed-contract-suite.test.ts`) run
- **THEN** every normalized forge, coverage check, address-comments draft, human decision brief, parallel fan-out, continuous-delivery boundary, review lens-tier, and run-spend budget invariant is enforced from a single canonical source with zero failures

