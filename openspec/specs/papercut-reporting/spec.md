# papercut-reporting Specification

## Purpose
Capture structured in-run friction reports so retro and improve can learn without waiting for a full accepted lesson cycle or inventing tracker tickets.
## Requirements
### Requirement: A run stores papercuts under its state root

A delivery run SHALL persist papercut reports only under the ledger state root for that run. Each report SHALL include `id`, UTC `at`, `stage`, `scriptOrSkill`, `tried`, `expected`, `actual`, `suggestedFix`, and `severity` (`friction` | `bug` | `docs`). Reports SHALL be append-only. They SHALL NOT be written beside the installed skill.

#### Scenario: A papercut is filed during a stage

- **WHEN** a stage files a papercut for the current run
- **THEN** a report with every required field exists under that run's state-root papercut store
- **AND** the installed skill directory is unchanged

#### Scenario: A concurrent clobber is refused

- **WHEN** a papercut write would overwrite an existing report id
- **THEN** the write fails closed
- **AND** earlier reports remain unchanged

### Requirement: Papercuts never open tracker or forge items by themselves

Filing a papercut SHALL NOT create a work item, merge request, or forge note. A Decisions line or rollup in the ledger MAY point at the report. Operator-approved improve or ordinary tickets remain the only paths that change the skill or tracker.

#### Scenario: Filing leaves remote systems untouched

- **WHEN** a papercut is filed
- **THEN** no work-item or forge create operation runs as a result of that file alone

### Requirement: Stages file after recovery fails once

A stage that hits unexpected or repeated friction SHALL follow its error-recovery table once, then file a papercut before a second blind retry of the same failed action. Ordinary first-recovery success SHALL NOT require a papercut. The four recovery-gated workflows (`skills/delivery/workflows/auto.md`, `skills/delivery/workflows/ticket-to-mr.md`, `skills/delivery/workflows/mr-review-to-ready.md`, and `skills/delivery/workflows/pipeline-monitoring.md`) SHALL share one bundled papercut reference (`skills/delivery/reference/papercut.md`) containing the exact `papercut.ts file` invocation and rules rather than duplicating the command block verbatim. Each workflow's `## Papercut after one failed recovery` section SHALL keep a short pointer to `skills/delivery/reference/papercut.md`, retain the `before any second blind retry` trigger and its workflow-specific escalation sentence, and omit the inline `papercut.ts file` command block.

#### Scenario: Second blind retry is blocked until a papercut exists

- **WHEN** the documented recovery for a failure has already been applied once and the same failure remains
- **THEN** the stage files a papercut before retrying that action again using the shared procedure in `skills/delivery/reference/papercut.md`

#### Scenario: First recovery success needs no papercut

- **WHEN** the documented recovery fixes the failure on the first try
- **THEN** the stage continues without filing a papercut

#### Scenario: All four recovery-gated workflows share one bundled papercut reference

- **WHEN** the contract suite checks `skills/delivery/reference/papercut.md` and the four recovery-gated workflows (`skills/delivery/workflows/auto.md`, `skills/delivery/workflows/ticket-to-mr.md`, `skills/delivery/workflows/mr-review-to-ready.md`, and `skills/delivery/workflows/pipeline-monitoring.md`)
- **THEN** `skills/delivery/reference/papercut.md` carries `# Papercut after one failed recovery`, the exact `papercut.ts file` invocation, every required flag (`--stage`, `--script`, `--tried`, `--expected`, `--actual`, `--fix`, `--severity`), the state-root papercuts path, the `before any second blind retry` rule, and the local-only `no work item, merge request, or forge note` rule unchanged
- **AND** each of the four workflows keeps `## Papercut after one failed recovery`, links to `skills/delivery/reference/papercut.md` via its relative path, retains `before any second blind retry` and its workflow-specific escalation line, and does not contain the inline `bun "${FACTORY_ROOT}/scripts/papercut.ts" file` command

#### Scenario: Auto retains its after-friction and sampled-retro subsections

- **WHEN** the contract suite inspects `skills/delivery/workflows/auto.md` after replacing only the three duplicated papercut paragraphs (lines 453-457) with the pointer to `skills/delivery/reference/papercut.md`
- **THEN** `skills/delivery/workflows/auto.md` retains both `### After friction` and `### Sampled failure retros` intact under `## Papercut after one failed recovery`

