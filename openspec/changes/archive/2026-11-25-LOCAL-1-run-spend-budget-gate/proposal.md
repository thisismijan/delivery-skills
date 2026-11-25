# Proposal

## Why

A delivery run can dispatch many workers before anyone notices the spend. Usage
capture exists but is tied to diagnostic profiling, never summed across a run,
and never checked before a fan-out. The skill already pauses for operator
decisions and resumes from the ledger; a budget pause should use that path
instead of killing the run or inventing a dollar figure the host never proved.

## What Changes

- Add a run-scoped spend accumulator under the ledger's state root, written
  through the durable generation-checked writer, recording limit, unit, soft
  fraction, spent amount, labelled source, per-tier dispatch counts,
  checkpoints, and an approved ceiling.
- Capture per-worker usage on every stage worker and worktree dispatch by
  reusing `capture-usage.ts`, always on for spend tracking and independent of
  `routingProfiling`.
- Add an optional host `usage` adapter capability so tokens or cost come from
  the adapter when the host exposes them; otherwise fall back to a labelled
  dispatch-count proxy. No host name enters the generic core.
- At each conductor stage boundary and before a fan-out batch, run a checkpoint
  gate: report spend in `report` mode; in `enforce` mode pause (never kill) at
  the soft threshold once and always at the hard ceiling, including in auto.
  Pre-fan-out estimates the batch and pauses before spending if it would cross
  the ceiling.
- A pause writes `[paused: budget]`, an Approvals-style ledger entry, and a
  decision brief via the existing choose-phase and async-answers patterns; the
  operator's reply raises the ceiling or confirms continuation, then the run
  resumes from the ledger.
- Add config knobs `budgetMode` (`off` | `report` | `enforce`, default
  `report`), `budgetLimit`, `budgetUnit`, and `budgetSoftFraction`. `enforce`
  without a limit is refused.
- Add a delivery plan / dry-run estimate that prints expected worker count and
  an estimated spend range from the run contract before any dispatch.

## Capabilities

### New Capabilities

- `run-spend-budget`: run-scoped spend tracking, honest source labelling, the
  checkpoint gate (pause, never kill), budget config, the optional usage
  adapter operation, and the up-front dry-run estimate

### Modified Capabilities

- `ledger-transitions`: treat `[paused: budget]` as a resumable status whose
  next step resumes after an Approval that raises the ceiling or confirms
  continuation; never treat a budget pause as a terminal stop
- `cost-efficient-routing`: keep diagnostic `routingProfiling` opt-in, and
  state that run-spend usage capture is always on and does not enable or
  depend on profiling

## Impact

- `factory/scripts/config.ts` and `config.test.ts` gain the budget knobs
- New spend accumulator and checkpoint helpers under `factory/scripts/` (and
  their tests), wired through the durable ledger writer
- `factory/scripts/capture-usage.ts` stays the capture primitive; call sites
  stop gating it on `routingProfiling` for spend
- `factory/scripts/adapter-contract.ts` and the cursor / claude-code adapters
  gain an optional usage operation
- `factory/scripts/next-action.ts`, `skills/delivery/workflows/auto.md`, and
  `skills/delivery/workflows/delivery-ledger.md` gain `[paused: budget]` and
  its resume path
- Conductor / stage-boundary wording names the budget checkpoint and the
  decision-brief + async-answers pause
- `factory/scripts/workflow-contracts.test.ts` and related contract tests cover
  the pause, resume, pre-fan-out check, and auto hard-ceiling behaviour
- A dry-run / plan estimate script (or mode) prints expected workers and a
  labelled spend range before dispatch

## Out of Scope

- Fixing ad-hoc benchmark orchestration that runs outside this skill (covered
  by the benchmark runbook's own budget rule)
- Inventing host prices inside the pack; any optional price table is
  operator-supplied and never presented as host-billed truth
- A hard spending cap in the operator's Cursor (or other host) account; that
  remains the only guard when the run's own number is wrong
- Changing quality gates, model selection, or level multipliers beyond reading
  them for estimates
