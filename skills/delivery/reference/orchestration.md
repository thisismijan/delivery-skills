# Orchestration policy

Read this before you dispatch a subagent or an isolated worker, before you
register or promote a fast model, and whenever `routingProfiling` is `always`.

Keep the lifecycle portable across conforming runtimes.

- Before the final groomed plan is approved, a mutating stage or a stage with
  an operator checkpoint runs in the main conversation. After continuous
  authorization is recorded, independent tickets may run as mutating isolated
  workers in separate worktrees. A worker stops at merge, risk acceptance, a
  failed or ambiguous gate, or candidate installation; it never tries to take
  that decision itself.
- Use one to four read-only subagents for bounded research, review, or
  evaluation. Give peers the same immutable brief and require structured
  results so failures cannot disappear in prose.
- A runtime-specific workflow helper may replace a large homogeneous read-only
  fan-out when the runtime advertises it. A delivery outcome must not depend on a helper that only one host provides.
- **Worker briefs are pointer-only.** A fan-out or research brief carries
  GOAL, SCOPE, RULED-OUT, and CONTEXT that names paths or URLs only. Paste no
  log bodies. Lint with `factory/scripts/brief-lint.ts check <brief.md>` before
  emit; a non-zero exit means the brief is not emitted. See
  `reference/fan-out-brief.md`.
- **Query-before-brief.** Before the conductor dispatches a worker, when a
  resume packet or accepted Lessons exist, read them first
  (`resume-packet.ts where`). Workers with `DELIVERY_WORKER_JOURNAL` set never
  read the shared ledger for this step.
- **Advisory worker results are bounded.** A research, CI-diagnosis, or other
  advisory worker returns `{ summary, facts, evidencePaths, truncated }`. The
  `summary` is at most 2 KiB and the whole JSON is at most 8 KiB. If the
  material does not fit, the worker writes the full text to a file under the
  run state root or its journal, lists that path in `evidencePaths`, and sets
  `truncated` to true. A truncated result with no `evidencePaths` is
  incomplete. Treat an oversized result as incomplete, never as agreement.
  Read the listed paths for detail; do not rebuild overflow from memory.
  Gating verdicts keep their own schemas and are not bound by these caps.
  `factory/scripts/worker-result-bounds.ts` checks the envelope.
- **Pipeline diagnosis offload.** A failed exact-revision pipeline is diagnosed
  by one standard-tier read-only worker given forge evidence paths, never raw
  logs, and returning the bounded envelope. It runs regardless of
  `routingProfiling`, starts no profile controller, and never replaces the
  frontier holdout review. Its hint is advisory; `pipeline-route.ts` decides,
  and a malformed or oversized return fails closed with no retry. See
  `workflows/pipeline-monitoring.md`.
- Store intermediate state in the ledger or a named artifact, not only in an
  agent result, script variable, or conversation context.
- **Session dispatch log.** Record every subagent dispatch under the run's state
  root regardless of `routingProfiling`: call
  `bun "${FACTORY_ROOT}/scripts/sessions.ts" start <repo-root> <run-id> --stage <stage> --subagent <name> --model <model-id> [--tier <tier>] [--key <KEY>]`
  before dispatch and
  `bun "${FACTORY_ROOT}/scripts/sessions.ts" finish <repo-root> <run-id> <id> [--status <completed|failed|stopped>] [--usage <usage.json>]`
  when it returns (or `sessions.ts record` after completion). Pass host-reported
  token and cost figures when present; never estimate missing tokens. Inspect
  active sessions at any time with `/delivery sessions [KEY | all]` or
  `bun "${FACTORY_ROOT}/scripts/sessions.ts" inspect "<repo-root>"`.
- Treat a missing, null, stalled, malformed, or unverified worker result as
  incomplete. Fail closed or report it as unverified; never count it as
  agreement.
- Start with a small slice. Expand fan-out only after its output contract and
  verification phase have succeeded. Do not spend dozens of agents on a task a
  bounded pass can answer.
- Reusable orchestration is promoted only after a real run succeeds. Generated
  orchestration never bypasses permission, correctness, security, failure, or
  rollback rules. Continuous authorization replaces repeated progression
  confirmations; it does not replace evidence gates.
- **Shadow model routing.** Diagnostic profiling is opt-in. Read
  `routingProfiling` from `bun "${FACTORY_ROOT}/scripts/config.ts"`; it defaults
  to `off` and is enabled only when `ROUTING_PROFILING=always`. In that mode, a
  frontier-level read-only `task-profile-controller` classifies each task.
  Factory stages persist that profile, gate outcomes,
  repairs, escalations, context size, wall time, and token, cost, or character
  counts under
  `.delivery/routing/`. `capture-usage.ts` records those figures; do not guess
  them. `select-model.ts` determines the required capability;
  `model-catalogue.ts` chooses an exact model from the runtime-advertised list.
  A runtime-advertised live frontier candidate can satisfy frontier work. A
  cheaper shadow recommendation is recorded, never dispatched. After each run,
  generate the routing comparison report and rebuild the evaluation corpus from
  those files. Name a model only from the list the runtime advertises, and
  never infer a name from the catalogue. Register a new exact fast id with
  `model-catalogue.ts register-fast`. Fast catalogue models stay evaluation-only
  until
  representative-run scores for the exact candidate clear the 90 percent bar
  and `fast-dispatch.ts promote` is run with `--approve` of that same id.
  Named safety floors block auth, crypto,
  migration, concurrency, distributed-state, weak-verification, and holdout
  work. Live availability stays unchanged without an exact operator promotion approval.
  Public rankings never promote.
  Test-repo stand-in scores never promote.
  Changing the catalogue does not change this run. With profiling off, skip
  the controller call and routing telemetry only. Live model selection,
  implementation, and holdout review remain unchanged, and every quality gate
  still runs.
