# Proposal

## Why

Delivery already spends on scripts, budget gates, and approval-gated
`improve`, but it still learns mostly after a retro, dumps large worker
output into the main session, and has no systematic way to shrink skill
prose or prove stage trajectories. Uber's skill-efficiency work shows that
in-run friction reports, recovery tables, bounded worker returns, offloaded
CI diagnosis, ablation, trajectory checks, and load-time bootstrap facts
cut cost and raise success without weakening gates. Those levers fit this
pack now that run spend is shipped.

## What Changes

- Add structured **papercut** reports agents file during a run (tried,
  expected, actual, suggested fix), stored under the state root, grouped by
  stage or script, and consumable by retro and `improve` without waiting for
  a full retro acceptance cycle.
- Add a **stage skill quality** contract: numbered steps with a soft verify,
  an error-recovery table per stage workflow (no bare "try again"), and a
  deterministic linter in `checks/` / factory scripts that fails CI on
  missing recovery tables or unverifiable steps for the named stage specs.
- Bound **worker and lens return schemas** so large logs stay in the worker
  journal or artifact; the parent receives only a size-capped structured
  summary. Fail closed when a return exceeds the bound or omits required
  fields.
- Offload **failed-pipeline diagnosis** (and similar long CI wait wakeups)
  to a standard-tier worker that returns a bounded diagnosis; the conductor
  does not paste raw job logs into the main context.
- Extend paired evaluation with an optional **ablation arm** (shorter prose
  or dropped section) so `improve` can prove a smaller skill is as good or
  better, not only add rules.
- Add **stage trajectory** fixtures that assert ordered tool or script
  sequences for critical paths (freeze before mutate, spend checkpoint
  before fan-out, holdout before publish, land only through the land gate).
- Add a **conductor bootstrap** script that precomputes next-action, budget
  snapshot, and run-contract hash for injection at stage start, saving model
  turns on Phase 0/1 facts the scripts already know.

## Capabilities

### New Capabilities

- `papercut-reporting`: durable in-run friction reports, grouping, and
  handoff into retro / improve without inventing tracker tickets by default
- `stage-skill-quality`: soft-verify steps, error-recovery tables, and the
  deterministic quality linter for delivery stage workflows
- `worker-result-bounds`: size-capped structured returns from workers and
  lenses; overflow stays in artifacts
- `pipeline-diagnosis-offload`: standard-tier bounded diagnosis on CI wait
  wakeups and failed pipelines
- `stage-trajectory-eval`: trajectory fixtures and a checker for critical
  delivery stage sequences
- `conductor-bootstrap-facts`: one script that prints next-action, spend
  snapshot, and contract identity for stage entry

### Modified Capabilities

- `paired-skill-evaluation`: optional ablation arm and scoring rules for
  shorter-prose candidates
- `improvement-state`: papercuts as an evidence source for candidate
  preparation; ablation candidate manifests
- `retro-cost-review`: surface papercut counts and top friction groups in
  the retro without inventing token figures
- `cost-efficient-routing`: state that pipeline diagnosis offload is live
  efficiency work, not diagnostic profiling, and does not change quality
  gates or frontier holdout

## Impact

- New scripts under `factory/scripts/` (papercut store, skill-quality check,
  worker-result bound helper, trajectory checker, conductor-bootstrap) plus
  tests
- Stage workflows under `skills/delivery/workflows/` gain recovery tables
  and bootstrap / papercut call sites
- `pipeline-monitoring.md`, `auto.md`, fan-out briefs, and
  `reference/orchestration.md` gain bounded-return and diagnosis-offload
  wording
- `improve.md` and paired-evaluation scripts gain ablation + papercut
  intake
- `checks/delivery-specs.test.ts` and `workflow-contracts.test.ts` enforce
  the new contracts
- Docs (`README`, `docs/`, `factory/CONVENTIONS.md`) describe the loop for
  operators

## Out of Scope

- A company-wide skills marketplace, Skill Workshop product, or find-skills
  discovery graph
- Cross-host skill install CLI parity with Uber's `aifx`
- A/B canaries of live skill text in production sessions
- Per-model compiled SKILL.md variants
- Weakening holdout, land, or any quality gate to save tokens
- Auto-filing tracker tickets from papercuts without operator approval
