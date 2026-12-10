# delivery-workflow-authority

## Purpose

Declares which delivery documents are live so historical files cannot override current workflow behaviour.
## Requirements
### Requirement: One declared live source per delivery rule
The delivery skill SHALL declare only its live workflow sources (the policy kernel `skills/delivery/SDLC-CONSTITUTION.md` and `skills/delivery/sdlc-constitution.json`, the conductor `skills/delivery/SKILL.md`, the auto next-step table `skills/delivery/workflows/auto.md`, the ledger spec `skills/delivery/workflows/delivery-ledger.md`, and the current stage specs). Retired historical workflow files (`NOTES.md` and `delivery-orchestrator.md`) SHALL reside only in checkout history documentation (`docs/history/NOTES.md` and `docs/history/delivery-orchestrator.md`) with their contents preserved, SHALL NOT exist inside `skills/`, and live skills SHALL NOT carry warnings telling readers to ignore them or links pointing to them.

#### Scenario: Installed skills expose only live workflow sources
- **WHEN** the delivery pack installs into a skills directory and the installed `delivery` skill tree is inspected
- **THEN** `skills/delivery/SKILL.md` declares only live bundled sources under `## Source of truth` and carries no warning to ignore `NOTES.md` or `delivery-orchestrator.md`
- **AND** neither `NOTES.md` nor `delivery-orchestrator.md` exists under `skills/delivery/workflows/`
- **AND** no live workflow file under `skills/delivery/workflows/` links to or defers to `NOTES.md` or `delivery-orchestrator.md`

#### Scenario: Historical workflow records live in checkout history documentation
- **WHEN** a maintainer inspects the repository checkout
- **THEN** `docs/history/NOTES.md` and `docs/history/delivery-orchestrator.md` exist with their non-actionable markers intact
- **AND** neither file is installed into a target skills directory by `install.sh`

### Requirement: Live contracts are independent of historical wording
The delivery contract suite SHALL assert live workflow rules against live files only, and SHALL NOT read historical workflow files from `skills/delivery/workflows/` or require wording from historical files.

#### Scenario: Live contract suite runs against installed skills without historical files
- **WHEN** the delivery contract suite runs from the checkout or from a fresh install
- **THEN** every live contract test passes without reading `NOTES.md` or `delivery-orchestrator.md` from `skills/delivery/workflows/`

### Requirement: Live workflow prose is free of placeholder glitches and duplicated stage invariants
Live workflow files (`skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, and `skills/delivery/workflows/mr-review-to-ready.md`) SHALL NOT contain leftover placeholder substitution glitches or duplicated runtime command blocks. In `skills/delivery/workflows/mr-review-to-ready.md`, both the pack correctness pass (`/code-review-max !<iid>`) and a host's native `/code-review max !<iid>` remain supported via a single clean step, while lightweight `/code-review` remains rejected. Stage skills that declare top hard rules (`skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, and `skills/groom/SKILL.md`) SHALL NOT repeat those hard rules in a trailing invariants section. All non-exempt live delivery workflows SHALL retain their required `## Never`, `## Terminal stops`, and `## Ledger writes` sections, and `skills/code-review-max/SKILL.md` SHALL retain its `## Never` section.

#### Scenario: Live workflows contain zero placeholder glitches
- **WHEN** the contract suite scans `skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, and `skills/delivery/workflows/mr-review-to-ready.md`
- **THEN** none of the substitution glitches (`the runtime or the runtime`, `a the runtime`, `target-repo the runtime`, `in the runtime compose`, standalone `the runtime:` block headings, `a draft-ready the tracker`, `groom-paths.ts*.md`, `groom-paths.tstracker-keys.md`, `Only the runtime`, or `the tracker transitions`) appears
- **AND** `skills/delivery/workflows/mr-review-to-ready.md` presents `/code-review-max !<iid>` once while still noting host-native `/code-review max !<iid>` and rejecting lightweight `/code-review`

#### Scenario: Stage skills omit duplicated trailing invariants while required sections remain intact
- **WHEN** the pack and installed contract suites inspect `skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, `skills/groom/SKILL.md`, `skills/code-review-max/SKILL.md`, and the live delivery workflows
- **THEN** `skills/execute/SKILL.md` and `skills/address-comments/SKILL.md` match no numbered trailing `**Invariants.**` item and `skills/groom/SKILL.md` contains no `### Step 11 - Invariants` heading
- **AND** all non-exempt live delivery workflows retain `## Never`, `## Terminal stops`, and `## Ledger writes`, and `skills/code-review-max/SKILL.md` retains `## Never`

