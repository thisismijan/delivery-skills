# Design

## Context

See proposal.md for motivation. Today:

- Stage workflows live under `skills/delivery/workflows/` with contract
  coverage in `checks/delivery-specs.test.ts` and
  `factory/scripts/workflow-contracts.test.ts`. Skill size ceilings exist;
  there is no recovery-table or soft-verify linter.
- Run state sits under the target repo's state root via
  `resolveStateRoot`. `improve` reads accepted retro Lessons only.
  There is no first-class friction artifact during a run.
- Fan-out briefs and orchestration require structured worker results, but
  they do not enforce a byte or line cap, so CI logs and research dumps can
  re-enter the conductor context.
- `pipeline-monitoring.md` already ends the turn instead of busy-polling.
  On wake, failure diagnosis still happens in the main session and can pull
  large forge output into context.
- `paired-evaluation.ts` judges baseline vs candidate utility. It has no
  third "shorter prose" arm.
- Conductor Phase 0/1 already shells out to `next-action.ts`,
  `run-spend.ts`, and constitution check as separate turns; nothing bundles
  those facts for a single bootstrap read.

## Goals / Non-Goals

**Goals:**

- One papercut schema and store that stages can append without MCP or
  tracker writes
- Deterministic skill-quality checks that fail closed in the contract suite
- Enforceable worker return bounds with artifact overflow
- Cheaper, bounded pipeline diagnosis that never replaces route decisions
- Ablation as an optional paired-eval arm feeding `improve`
- Trajectory fixtures for a small set of critical sequences
- One bootstrap script the conductor reads at stage entry

**Non-Goals:**

- Auto-opening forge or tracker issues from papercuts
- Replacing `improve`'s operator approval gate
- Moving quality gates or frontier holdout onto cheaper models
- Marketplace / discovery / multi-host install tooling
- Full session-trace indexing product

## Decisions

- **Papercut storage:** JSONL (or one JSON file per report) under
  `<state-root>/runs/<run-id>/papercuts/`, written by
  `factory/scripts/papercut.ts` with the same generation discipline as other
  run artifacts (refuse concurrent clobber; append-only reports). Schema
  fields: `id`, `at` (UTC), `stage`, `scriptOrSkill`, `tried`, `expected`,
  `actual`, `suggestedFix`, `severity` (`friction` | `bug` | `docs`),
  optional `evidencePath` (artifact only, never secrets). Alternative:
  Markdown in the ledger. Rejected because grouping and improve intake need
  structured fields; the ledger gets a one-line Decisions pointer per
  report or a rollup.
- **When to file:** Stage workflows name an explicit "file papercut when
  struggling" step after a known recovery path fails once, and before a
  second blind retry. Not every error: the recovery table owns first
  response; a papercut is for unexpected or repeated friction. Conductor
  never invents tracker tickets from these.
- **Improve intake:** `improve` preparation may select papercuts grouped by
  `scriptOrSkill` with count ≥ N (default 2) or severity `bug`, alongside
  accepted Lessons. Papercuts alone never install; they only seed a
  candidate that still faces paired eval and operator apply.
- **Skill quality linter:** Extend checks (script
  `factory/scripts/skill-quality.ts check`) that parse named workflow files
  for (1) numbered steps, (2) a soft-verify cue per step or an explicit
  "verify:" sibling, (3) an `## Error recovery` table with Failure | Fix
  rows and no sole cell equal to "try again". Start with the workflows the
  proposal names as critical (execute path, address-comments, land /
  pipeline-monitoring, auto loop boundaries). Do not require every
  historical note file.
- **Worker result bounds:** Define a shared Zod (or JSON schema) envelope
  `{ summary, facts[], evidencePaths[], truncated: boolean }` with
  `summary` ≤ 2 KiB and total JSON ≤ 8 KiB for research / CI-diagnosis /
  advisory lens returns. Gating verdicts stay on their existing
  `subagent-outputs.ts` schemas; bounds apply to bulky advisory payloads.
  Overflow MUST be written under `.delivery/` or the worker journal path
  named in `evidencePaths`. Parent ignores overflow bytes not linked.
- **Pipeline diagnosis offload:** On open-change or default-branch pipeline
  **failure** (not every wait wakeup), auto dispatches one standard-tier
  read-only worker with forge evidence paths, not raw log paste. Worker
  returns the bounded envelope plus a classification hint;
  `pipeline-route.ts` remains authoritative for retry / fix / escalate.
  Success and still-running paths stay as today (end turn / subscribe).
- **Ablation arm:** Paired eval gains optional `arms: [baseline, candidate]`
  or `[baseline, candidate, ablation]` where ablation is the candidate with
  named sections removed or a declared shorter tree. Scoring: ablation may
  pass when utility ≥ candidate within the existing margin and all hard
  gates pass; improve may prefer ablation when it wins or ties. Do not
  replace the three-run minimum.
- **Trajectory eval:** A small fixture directory
  `factory/scripts/trajectory-fixtures/` with ordered expected script
  invocations (substring match on argv), checked by
  `trajectory-check.ts` against recorded run journals or synthetic traces
  in tests. Live runs are not blocked by trajectory in v1; CI contract
  tests own the fixtures. Alternative: LLM-as-judge trajectory. Rejected
  for v1 as flaky and expensive; deterministic sequences first.
- **Bootstrap facts:** `conductor-bootstrap.ts <root> <args…>` prints one
  JSON object: `nextAction`, `spend` (or null when budget off),
  `contract` `{ path, hash }` or null, `runId`. Conductor Phase 1 reads it
  once after ledger reconcile. It calls existing helpers; it does not
  duplicate their logic.

## Risks / Trade-offs

- [Papercut noise floods improve] → Require grouping thresholds; severity
  filter; never auto-apply; operator still approves candidates.
- [Bounds hide needed detail] → `evidencePaths` required when
  `truncated: true`; route scripts must read artifacts, not only summary.
- [Diagnosis worker wrong classification] → Hint is advisory;
  `pipeline-route.ts` and frozen contract still decide; fail closed on
  malformed returns.
- [Ablation removes a safety rule] → Hard gates and contract tests still
  run on every arm; ablation cannot drop required recovery tables or
  constitution checks.
- [Trajectory fixtures drift from real prompts] → Keep fixtures tied to
  script names the workflows already mandate; workflow-contracts tests
  fail when wording drops those invocations.
- [Bootstrap adds a new single point of failure] → Non-zero exit fails
  closed like other Phase 1 scripts; stages may still call helpers
  individually if bootstrap is unavailable only after an explicit doctor
  finding — default is fail closed.

## Migration Plan

1. Land scripts + schemas + contract tests behind workflows that do not yet
   require papercut or bootstrap call sites (tests green).
2. Add recovery tables and linter allowlist for critical workflows; fix
   wording until `skill-quality.ts check` passes.
3. Wire bootstrap and papercut steps into conductor / auto / improve /
   pipeline-monitoring in one follow-through commit set per task group.
4. Enable ablation in improve as opt-in via candidate manifest field.
5. Docs update last so operator text matches shipped behaviour.
6. Rollback: remove call sites and leave scripts unused; state-root
   papercuts are inert data. No ledger format break if Decisions lines stay
   append-only one-liners.

## Open Questions

None that block specs or task breakdown. Default papercut grouping
threshold (2) and envelope sizes (2 KiB / 8 KiB) are design defaults;
tuning them later does not change requirement shape.
