# Design

## Context

See proposal.md for motivation. Today:

- `factory/scripts/ledger-store.ts` is the only durable, generation-checked
  writer for run state under the state root from `resolveStateRoot`.
- `factory/scripts/capture-usage.ts` already records host tokens, `costUsd`,
  characters, or `unavailable`, plus wall time — but call sites gate it on
  `routingProfiling === "always"`.
- `skills/delivery/reference/decision-brief.md` and `async-answers.md` already
  define pause-and-ask: choose phase with no recommendation, end the turn, and
  resume from the ledger when the operator replies.
- Status tags and the auto next-step table live in
  `skills/delivery/workflows/delivery-ledger.md` and `auto.md`, selected by
  `factory/scripts/next-action.ts`. `[waiting: <what>]` resumes; `[stopped: …]`
  never retries. There is no budget pause tag yet.
- Levels in `factory/scripts/levels.ts` already scale fan-out multipliers used
  for an up-front estimate.
- Adapters declare portable capabilities in
  `factory/scripts/adapter-contract.ts` (`process.run`, `agent.dispatch`, …).
  There is no usage capability today.
- The pack is host-agnostic and carries no prices. A parent often cannot see a
  child agent's tokens synchronously.

## Goals / Non-Goals

**Goals:**

- One honest, labelled spend record per run that survives pause and resume
- Checkpoint and pre-fan-out gates that pause through the existing decision
  path instead of inventing a new control plane
- Config that defaults to visibility (`report`) before enforcement
- An up-front estimate the operator can approve before any dispatch

**Non-Goals:**

- Guaranteeing host-billed accuracy when the host reports nothing
- Replacing the operator's account-level hard spend cap
- Changing quality gates, model selection, or level semantics beyond reading
  them for estimates
- Fixing out-of-skill benchmark orchestration

## Decisions

- **Spend record location:** a sibling JSON file beside the ledger,
  `<state-root>/runs/<run-id>.spend.json`, mutated only through a helper that
  takes the same expected generation the ledger writer uses (read ledger
  generation, write `ledger-store` with an Approvals/Decisions touch when the
  status or Approval changes, and write the spend file in the same critical
  section). Alternative considered: embed the whole accumulator in the
  Markdown ledger. Rejected because numeric rollups and checkpoint arrays are
  awkward in append-only prose and harder to test; the ledger still carries the
  human status tag and Approvals lines.
- **Script split:** `factory/scripts/run-spend.ts` owns schema, append, soft/hard
  checks, pre-fan-out estimate, and ceiling raise. `factory/scripts/budget-estimate.ts`
  (or a `estimate` subcommand) owns the dry-run from a frozen run contract.
  Keep capture in `capture-usage.ts`; do not fork a second capture format.
- **Source precedence, honest by construction:** when appending, prefer
  `host.costUsd` → price host tokens with an optional operator table from env
  (unset means "do not dollarise tokens") → else add
  `DISPATCH_TIER_ESTIMATE[tier]` and set source `dispatch-estimate`. If a run
  mixes sources, store `mixed` and keep per-entry provenance in `checkpoints`
  / append log so a brief can explain the mix. Never invent a blended dollar
  total that hides the estimate.
- **Dispatch-tier estimates:** conservative constants living next to levels
  (one number per model tier the factory already names: standard/frontier
  workers, review lenses, etc.). They are proxies for gating in `dispatches`
  unit mode and for labelled ranges when unit is `usd`/`tokens` without host
  signals — always printed as estimates.
- **Status tag `[paused: budget]`:** new resumable tag, not reused
  `[waiting: …]`. Waiting already means "pipeline / deploy / person signal";
  budget is an operator decision with Approvals semantics. `next-action.ts`
  maps it like other wait-on-operator states until an Approval arrives, then
  returns the next legal lifecycle step. Do not overload `[stopped: …]`.
- **Effective ceiling:** `approvedCeiling` starts as `budgetLimit` and only
  moves upward through an Approvals line parsed by the spend helper (same
  UTC-time line rules as other Approvals). Soft pause arms once per ceiling
  value; raising the ceiling re-arms soft for the new value.
- **Config:** extend the zod settings in `config.ts` with `budgetMode`,
  `budgetLimit`, `budgetUnit`, `budgetSoftFraction`. Env names
  `BUDGET_MODE`, `BUDGET_LIMIT`, `BUDGET_UNIT`, `BUDGET_SOFT_FRACTION`.
  `enforce` without a positive limit fails at `loadConfig`, matching other
  fail-closed knobs. Default `report` so existing runs gain visibility without
  new pauses.
- **Adapter usage capability:** add optional `usage.read` (or `usage`) to
  `ADAPTER_CAPABILITY_IDS` as a non-required capability — manifests may omit
  it only if we treat absence as unavailable; prefer requiring the id with
  `available: false` for cursor and claude-code until each host can fill it in,
  matching how other portable capabilities are listed. Core calls through the
  generated runtime manifest only.
- **Conductor hook points:** stage-boundary section in
  `skills/delivery/SKILL.md` and the fan-out path in `auto.md` call
  `run-spend.ts check` / `run-spend.ts preflight-batch` before dispatch.
  Wording is enforced by `workflow-contracts.test.ts`, same pattern as resume
  packet and routing profiling pointers.
- **Decision brief content:** choose-phase options are exactly carry on (soft
  only), raise the limit (new ceiling), or stop. The brief repeats `spent`,
  ceiling, unit, and `source` label. No recommendation in the first turn
  (existing decision-brief rule).
- **Dry-run estimate:** read frozen run contract + level settings; multiply
  ticket count × stage worker shapes × level fan-out caps into a worker-count
  band and a spend range from tier estimates. Print before init/auto dispatch;
  do not write the spend file until the run actually starts.
- **`budgetMode: off`:** no accumulator writes, no checkpoint pauses, no
  dry-run requirement. Profiling behaviour unchanged.

## Risks / Trade-offs

- [Dispatch estimates under- or over-count real spend] → Mitigation: label
  every number; default mode is `report`; hard account caps remain the last
  line of defence. Specs forbid presenting estimates as billed truth.
- [Parent cannot see child tokens synchronously] → Mitigation: pre-fan-out uses
  the dispatch proxy before launch; actuals append when each worker finishes;
  hard ceiling still pauses before the next batch.
- [Soft-pause once vs nagging] → Mitigation: soft fires once per
  `approvedCeiling`; hard always fires. Documented in the brief.
- [New status tag widens the ledger vocabulary] → Mitigation: single tag,
  covered by delivery-specs status-tag tests and next-action table; never-retry
  rules stay on `[stopped: …]` only.
- [Optional price table misused as host truth] → Mitigation: source stays
  `host-tokens` (not `host-cost`) when dollars come from the operator table;
  briefs say so.

## Migration Plan

- Ship with default `budgetMode=report`: existing operators see checkpoint
  lines, no new pauses.
- Operators opt into `enforce` by setting a positive `BUDGET_LIMIT`.
- No conversion of old ledgers; runs without a spend file create one on first
  append when mode is `report` or `enforce`.
- Adapter manifests gain the usage capability entry with `available: false`
  until a host implements it.

## Open Questions

- Exact conservative per-tier estimate constants (leave as named placeholders
  in implementation until measured against recent delivery runs).
- Whether dry-run lives as `run-spend.ts estimate` or a separate
  `budget-estimate.ts` binary — same behaviour either way; pick during apply
  to match neighbouring CLI style.
