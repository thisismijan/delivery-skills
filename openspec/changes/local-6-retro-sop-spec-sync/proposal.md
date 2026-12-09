# Proposal

## Why

Operators settle edge-case rules in grooming `decisions.md` files and accept
external facts through `acknowledged needs-validation` lines in the ledger's
`## Approvals` section. Retro reads those files for the timeline but never asks
whether the repository's specs, ADRs, or runbooks already record what was
decided. Human procedures and agent instructions then drift apart.

## What Changes

- Retro gains Step 11a, "Sync SOPs and specs", between the token cost review and
  Present. It inspects grooming `decisions.md` files and acknowledged
  `needs-validation` Approvals lines in scope and identifies durable edge-case
  rulings or operational facts the repository docs do not yet reflect.
- Each candidate is listed with its source link and a suggested durable target:
  `openspec/specs/`, an ADR, or a runbook.
- When there are no candidates, retro reports that no SOP or spec sync
  candidates were found.
- Retro emits proposal or ticket text only. A new `Never` rule forbids editing
  repository docs, ADRs, runbooks, or `openspec/specs/` during retro.
- Present and Ledger writes carry the candidates and their dispositions.
- Contract tests pin each of these in `delivery-specs.test.ts`.

## Capabilities

### New Capabilities

- `retro-sop-sync`: retro surfaces settled grooming decisions and acknowledged
  `needs-validation` facts as durable documentation sync proposals, without
  editing documentation itself.

## Impact

`skills/delivery/workflows/retro.md` (new Step 11a, plus one line each in
Present, Ledger writes, and Never) and
`skills/delivery/checks/delivery-specs.test.ts`. Step 11 is unchanged.
`factory/scripts/needs-validation.ts` and its acknowledgement gating are
unchanged. No `SKILL.md` changes.
