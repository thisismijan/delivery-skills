## ADDED Requirements

### Requirement: Conditional auto, ledger, and conductor procedures load from bundled references on demand

`skills/delivery/workflows/auto.md` SHALL keep `## Start`, `## The loop`, and
`## Error recovery` inline and passing `factory/scripts/skill-quality.ts`, and
SHALL move multi-key fan-out, sandbox execution, idle/finished worker
reconciliation, worktree close, and sampled failure retros into
`skills/delivery/reference/auto-fan-out.md`, and land gating plus branch
conflict updates into `skills/delivery/reference/auto-land-and-conflicts.md`,
leaving concise on-demand pointers in `skills/delivery/workflows/auto.md`.
`skills/delivery/workflows/delivery-ledger.md` SHALL keep `## Location and
identity`, `## Format`, `## Verdict kinds`, `## Write rules`, `## Status tags`,
and `## Writes the conductor owns` inline, and SHALL move parallel worker
journal details, rare approval templates (needs-validation acknowledgement,
sensitive-ticket approach confirmation, and improvement approval), and the
verdict-freshness `git patch-id --stable` procedure into
`skills/delivery/reference/ledger-extensions.md`, leaving concise on-demand
pointers in `skills/delivery/workflows/delivery-ledger.md`.
`skills/delivery/SKILL.md` SHALL move the budget checkpoint, ceiling-pause
(`[paused: budget]`), `preflight-batch`, spend recording, and approval-resume
procedures out of `## Stage boundaries` into
`skills/delivery/reference/budget-gate.md`, leaving a concise pointer in
`skills/delivery/SKILL.md`, and `factory/skill-size-ceilings.json` SHALL record
the lowered byte ceiling matching `skills/delivery/SKILL.md`'s post-extraction
size. Every trajectory fixture under `factory/scripts/trajectory-fixtures/`
SHALL name the workflow or bundled reference files that contain its mandated
script invocations so `workflowMismatches` reports zero mismatches.

#### Scenario: Standard single-ticket auto workflow keeps core loop inline and points to on-demand references

- **GIVEN** a standard single-ticket delivery run starts without multi-key fan-out, landing, or merge conflicts
- **WHEN** `skills/delivery/workflows/auto.md`, `skills/delivery/reference/auto-fan-out.md`, and `skills/delivery/reference/auto-land-and-conflicts.md` are inspected and `factory/scripts/skill-quality.ts` runs
- **THEN** `skills/delivery/workflows/auto.md` retains `## Start`, `## The loop`, and `## Error recovery` inline with zero skill-quality issues, points to `reference/auto-fan-out.md` and `reference/auto-land-and-conflicts.md`, and does not inline the multi-key fan-out, sandbox, idle reconciliation, land, conflict update, or journal-sampling command blocks, while those full procedures and script invocations live intact in `skills/delivery/reference/auto-fan-out.md` and `skills/delivery/reference/auto-land-and-conflicts.md`

#### Scenario: Standard ledger workflow keeps core specification inline and points to ledger extensions

- **GIVEN** a standard delivery run opens `skills/delivery/workflows/delivery-ledger.md`
- **WHEN** `skills/delivery/workflows/delivery-ledger.md` and `skills/delivery/reference/ledger-extensions.md` are inspected
- **THEN** `skills/delivery/workflows/delivery-ledger.md` retains `## Format`, `## Verdict kinds`, `## Status tags`, and `## Writes the conductor owns` inline, points to `reference/ledger-extensions.md` for parallel worker journals, rare approval templates, and verdict-freshness patch-id computation, and does not inline the `git patch-id --stable` snippet or detailed parallel worker reconciliation prose, while `skills/delivery/reference/ledger-extensions.md` holds those complete procedures and templates

#### Scenario: Conductor loads budget-pause and batch-preflight procedures on demand with updated ceiling and passing trajectories

- **GIVEN** a delivery run does not hit a budget pause when loading `skills/delivery/SKILL.md`
- **WHEN** `skills/delivery/SKILL.md`, `skills/delivery/reference/budget-gate.md`, `factory/skill-size-ceilings.json`, and `factory/scripts/trajectory-check.ts` are verified
- **THEN** `skills/delivery/SKILL.md` points `## Stage boundaries` to `reference/budget-gate.md` without inlining `run-spend.ts` checkpoint, pause, or `preflight-batch` blocks, `skills/delivery/reference/budget-gate.md` contains the complete budget gate, pause, preflight-batch, spend-recording, and resume procedures, all trajectory fixtures pass with zero `workflowMismatches`, and `factory/skill-size-ceilings.json` records `skills/delivery/SKILL.md`'s exact lowered byte size
