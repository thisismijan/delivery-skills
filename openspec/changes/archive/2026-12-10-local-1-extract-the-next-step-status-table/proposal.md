## Why

Every single-step delivery command ends with a `Next:` line and today tells the
conductor to read `skills/delivery/workflows/auto.md` (about 32 KB) only to look
up one row of the Next-step status table. Moving that table into its own
dedicated bundled reference file lets single-step runs and `next-action.ts` read
a small reference instead of loading the entire auto workflow, while keeping one
source of truth shared with `auto.md`.

## What Changes

- Add `skills/delivery/reference/next-step-table.md` containing the
  `### Next step by status` table with every existing ledger status row
  unchanged in meaning, mapping, and wording.
- Update `skills/delivery/SKILL.md` (`## Source of truth` and
  `### Every other entry`) and `skills/delivery/reference/entries.md`
  (`## Single steps`, `## Entry B — Resume`, and `## Entry S — Status`) so
  single-step Next-line lookups read `reference/next-step-table.md` and read
  `workflows/auto.md` only for `auto`.
- Update `skills/delivery/workflows/auto.md` (`## The loop` and
  `### Next step by status`) to point to `reference/next-step-table.md` without
  duplicating any status-table rows.
- Update `factory/scripts/next-action.ts` to read
  `reference/next-step-table.md` instead of `workflows/auto.md` when resolving
  the next verb for a ledger status.
- Update `skills/delivery/checks/delivery-specs.test.ts` and
  `factory/scripts/next-action.test.ts` to validate the extracted table,
  single-step pointers, non-duplication in `auto.md`, and resolver independence
  from `workflows/auto.md`, and keep `skills/delivery/SKILL.md` within its
  recorded size ceiling in `factory/skill-size-ceilings.json`.

### Out of Scope

- Moving fan-out, land, conflict-update, budget, or ledger edge-case sections
  out of `auto.md`, `delivery-ledger.md`, or `delivery/SKILL.md` (handled in a
  separate slice).
- Changing the meaning of any ledger status tag, the next step it maps to, or
  the wording of the `Next:` line shown to the operator.
- Modifying `skills/delivery/SDLC-CONSTITUTION.md` or
  `skills/delivery/sdlc-constitution.json`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delivery-native-workflow`: extract the Next-step status table into a
  dedicated bundled reference (`reference/next-step-table.md`) as the single
  source of truth for single-step runs, `auto.md`, and `next-action.ts`.

## Impact

- `skills/delivery/reference/next-step-table.md` (new)
- `skills/delivery/SKILL.md`
- `skills/delivery/reference/entries.md`
- `skills/delivery/workflows/auto.md`
- `factory/scripts/next-action.ts`
- `factory/scripts/next-action.test.ts`
- `skills/delivery/checks/delivery-specs.test.ts`
- `factory/scripts/workflow-contracts.test.ts`
- `factory/skill-size-ceilings.json`
