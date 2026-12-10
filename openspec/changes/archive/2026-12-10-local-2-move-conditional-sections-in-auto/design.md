## Context

Every standard single-ticket delivery run loads `skills/delivery/SKILL.md` (22,358 bytes), `skills/delivery/workflows/delivery-ledger.md` (16,659 bytes), and, for `/delivery auto`, `skills/delivery/workflows/auto.md` (29,259 bytes). Although `LOCAL-1` extracted `reference/next-step-table.md` for single-step `Next:` lookups, those three files still embed ~20 KB of conditional procedures used only on rare paths: multi-key worktree fan-out, sandbox container orchestration, idle/finished worker reconciliation, journal sampling, land gating, branch conflict rebasing, parallel worker journal details, rare approval templates, the `git patch-id --stable` snippet, and budget ceiling-pause enforcement.

`install.sh` copies every directory under `skills/` recursively (`cp -R`), so new bundled reference files under `skills/delivery/reference/` are packaged automatically for both checkout runs and fresh installs with no installer changes. Several existing test suites (`skills/delivery/checks/delivery-specs.test.ts`, `factory/scripts/workflow-contracts.test.ts`, `factory/scripts/branch-update.test.ts`, `factory/scripts/conflict-resolver.test.ts`, `factory/scripts/idle-reconcile.test.ts`, `factory/scripts/worker-watch.test.ts`) and three trajectory fixtures (`factory/scripts/trajectory-fixtures/land-through-gate.json`, `factory/scripts/trajectory-fixtures/query-before-dispatch.json`, `factory/scripts/trajectory-fixtures/spend-before-fan-out.json`) currently read those conditional clauses directly from `auto.md`, `delivery-ledger.md`, or `SKILL.md`. Other existing tests (`factory/scripts/resume-packet.test.ts`, `factory/scripts/conductor-coexistence.test.ts`, `factory/scripts/next-action.test.ts`, `factory/scripts/risk-zones.test.ts`) read only sections that stay inline and require no changes.

## Goals / Non-Goals

**Goals:**
- Extract conditional procedures from `skills/delivery/workflows/auto.md`, `skills/delivery/workflows/delivery-ledger.md`, and `skills/delivery/SKILL.md` into four cohesive bundled references under `skills/delivery/reference/`, avoiding <1 KB micro-references.
- Leave exact, action-triggered pointers in each source file while keeping `## Start`, `## The loop`, and `## Error recovery` inline in `auto.md`, and keeping `## Location and identity`, `## Format`, `## Verdict kinds`, `## Write rules`, `## Status tags`, and `## Writes the conductor owns` inline in `delivery-ledger.md`.
- Keep every script invocation, exit code, rule, and safety boundary verbatim in the extracted reference files so zero runtime behavior or policy changes occur.
- Update the three affected trajectory fixtures so `workflowMismatches` stays at zero for all five required trajectories (`freeze-before-mutate`, `land-through-gate`, `query-before-dispatch`, `spend-before-fan-out`, `holdout-before-publish`).
- Lower `"skills/delivery/SKILL.md"` in `factory/skill-size-ceilings.json` from `22358` to its exact post-extraction byte size (expected ~20,600 bytes, strictly below 22,358) via `bun factory/scripts/skill-size.ts raise skills/delivery/SKILL.md`.
- Re-point existing contract tests to the extracted references and add assertions that verify the source files point to those references and no longer duplicate the moved procedures inline.

**Non-Goals:**
- Modifying any TypeScript script runtime behavior (`run-spend.ts`, `branch-update.ts`, `idle-reconcile.ts`, `worker-watch.ts`, `sandbox-run.ts`, `forge-provider.ts`, `ledger-store.ts`, `skill-quality.ts`).
- Changing `skills/delivery/reference/next-step-table.md`, stage loop ordering, `SDLC-CONSTITUTION.md`, or `sdlc-constitution.json`.
- Touching `skills/delivery/workflows/release-readiness.md`, `skills/draft/reference/bounced-tickets.md`, or `docs/` (avoiding unnecessary overlap with concurrent pack slices; both files still reach the extracted rules through the preserved inline headings and pointers in `skills/delivery/workflows/delivery-ledger.md`).

## Decisions

### 1. Four cohesive bundled reference files under `skills/delivery/reference/`

- **Cross-link convention inside `skills/delivery/reference/*.md`**: use skill-root-relative backtick paths (`` `reference/<file>.md` ``), matching `skills/delivery/reference/entries.md` and `skills/delivery/SKILL.md`.

1. **`skills/delivery/reference/auto-fan-out.md` (new)** — extracted from `skills/delivery/workflows/auto.md`:
   - Top heading `# Auto multi-key fan-out and worker lifecycle` with sections `## Multi-key wave dispatch`, `## Worker monitoring and reconciliation`, and `## Sampled failure retros`.
   - Holds the full 6-step multi-key fan-out procedure verbatim: wave sizing with `config.ts ready-wave`, `maxParallelWorktrees` / `MAX_PARALLEL_WORKTREES` / `maxAwaitingReview` / `MAX_AWAITING_REVIEW` / `heldForReview`, the budget checkpoint sentence updated to reference `reference/budget-gate.md` ("Before dispatching that batch, run the budget checkpoint in `reference/budget-gate.md`, including `scripts/run-spend.ts preflight-batch <repo-root> <run-id> <tiers-json>` in `enforce` mode so a batch that would cross the ceiling pauses with `[paused: budget]` before any agent launches. Auto still honours the hard ceiling."), detached worktrees and `worktree-files.ts copy`, `sandbox-run.ts check|run|stop` and safe `git -c core.fsmonitor=false -c core.hooksPath=/dev/null <command>`, `agent.dispatch` with `DELIVERY_WORKER_JOURNAL` and `DELIVERY_LEVEL`, query-before-brief with `resume-packet.ts where` and `brief-lint.ts check`, batch monitoring with `worker-watch.ts`, `idle-reconcile.ts`, finished-worker Exit 4 reconciliation, `run-spend.ts record`, and `worktree-close.ts`.
   - Holds `## Sampled failure retros` (`sample-worker-journals.ts sample` and `install` always false), since worker journals exist only under `<state-root>/workers/<run-id>/` during multi-key fan-out. Grouping it here avoids creating a ~400-byte micro-reference.
2. **`skills/delivery/reference/auto-land-and-conflicts.md` (new)** — extracted from `skills/delivery/workflows/auto.md`:
   - Top heading `# Auto land gate and conflict update` with sections `## Land` and `## Conflict update`.
   - `## Land` holds `forge-provider.ts land` verbatim, every merge gate check, reviewer settle / `REVIEW_SETTLE_MINUTES` / `REVIEW_QUIET_HOURS`, exit codes 0/3/1, session-tools boundary (`with session tools only, the merge stays the operator's`), and `never merge any other way`.
   - `## Conflict update` holds `branch-update.ts update` verbatim, exit codes 0/3/4/1, `conflict-resolver` subagent dispatch, `**Could not keep**` abort rule, `branch-update.ts push`, `[addressed !N]`, rerun green gate and delta review, and `Never update the target branch`.
3. **`skills/delivery/reference/ledger-extensions.md` (new)** — extracted from `skills/delivery/workflows/delivery-ledger.md`:
   - Top heading `# Delivery ledger extensions` with sections `## Parallel worker journals`, `## Rare approval templates`, and `## Verdict freshness`.
   - `## Parallel worker journals` holds the full parallel worker journal prose verbatim (coordinator reservation, `DELIVERY_WORKER_JOURNAL` writes via `ledger-store.ts`, heartbeat, idle/finished reconciliation, `applies nothing that worker writes afterwards`, kept-worktree logging `kept worktree <path> for <KEY>: <reasons>`, and `/delivery status` kept-worktree listing).
   - `## Rare approval templates` holds the three rare approval bullets verbatim from `delivery-ledger.md`:
     1. Needs-validation acknowledgement (`- <yyyy-mm-ddThh:mm:ssZ> !<iid> — acknowledged needs-validation <id> — <who> — "<operator's words>"`, merge-request scope not head, `continuous-delivery: yes` never authorizes it, worker/coordinator isolation).
     2. Sensitive work-item approach confirmation (`- <yyyy-mm-ddThh:mm:ssZ> <KEY> — <subject> approach confirmed <the approach> — <who> — "<operator's words>"`, key scope, `feasibility-approval.ts extract`).
     3. Improvement approval (`/delivery improve apply <candidate>` / `rollback <version>`, exact id and baseline hash).
   - `## Verdict freshness` holds the `git patch-id --stable` bash snippet, Head/Patch-id comparison table, and empty-diff terminal stop verbatim.
4. **`skills/delivery/reference/budget-gate.md` (new)** — extracted from `skills/delivery/SKILL.md`:
   - Top heading `# Budget gate` holding the full `scripts/run-spend.ts check`, `report` vs `enforce` behavior, `[paused: budget]` pause flow with human decision brief choose phase and `reference/async-answers.md`, never stop/kill/discard artifacts for budget alone, `scripts/run-spend.ts preflight-batch`, `scripts/run-spend.ts record`, `routingProfiling` independence, positive `BUDGET_LIMIT`, `scripts/run-spend.ts raise-ceiling`, `scripts/run-spend.ts confirm`, and `budgetApproval` for `next-action.ts`.

### 2. Inline retention and exact pointers in source files

- **`skills/delivery/workflows/auto.md`**:
  - Keeps `## Inputs`, `## Start` (steps 1–4 with soft verify cues, `conductor-bootstrap.ts`, `sdlc-constitution.ts freeze|check`, `ciRetry`, `continuous-delivery: yes`, `DELIVERY_LEVEL`), `## The loop` (steps 1–5 with soft verify cues, `checkCapabilities`, `reference/next-step-table.md`), `### Next step by status` (`reference/next-step-table.md` pointer, `**An open needs-validation item.**`, `**Review rounds.**`, `**Archive.**`), `## When to ask` (including `risk-zones.ts check`), `## Waiting` (including `forge-provider.ts read`), `## Context`, `## Ending a turn`, `## Ledger writes`, `## Terminal stops`, `## Papercut after one failed recovery` (`../reference/papercut.md`, `### After friction`), `## Error recovery` (required by `skill-quality.ts`), and `## Never`.
  - Replaces the three moved procedures with exact pointers preserving existing cross-reference anchors (`**Land.**`, `### Choosing a key`, `### Sampled failure retros`):
    1. Under `### Next step by status`, replace the Land + Conflict update blocks with:
       `**Land.** At \`[go !N]\`, or when land or readiness stops solely because the change has conflicts, read and follow \`reference/auto-land-and-conflicts.md\` (never merge any other way; with session tools only, the merge stays the operator's).`
       Keeping the `**Land.**` bold label preserves existing `(see **Land**)` and `as **Land** says` references in `auto.md` line 9 and `skills/delivery/reference/next-step-table.md`.
    2. Under `### Choosing a key`, keep the single-key bullet, the epic bullet, the no-sequential-fallback bullet, and the generation compare-and-swap bullet, and replace the 6-step fan-out body with:
       `- More than one key can start now: automatically fan out the ready wave in isolated worktrees by reading and following \`reference/auto-fan-out.md\` (wave caps, budget preflight, sandbox, idle/finished reconciliation, and worktree close). Serial execution is allowed only for a real blocking edge recorded in the approved plan.`
    3. Under `## Papercut after one failed recovery` -> `### Sampled failure retros`, keep the `### Sampled failure retros` heading (preserving heading order after `### After friction`) and replace the command block with:
       `When worker journals exist under \`<state-root>/workers/<run-id>/\`, read **Sampled failure retros** in \`reference/auto-fan-out.md\`.`
- **`skills/delivery/workflows/delivery-ledger.md`**:
  - Keeps inline: `## Location and identity`, `## Format`, `## Verdict kinds`, `## Write rules` (all core write rules including `ledger-store.ts`, `recover`, `append-verdict`, `append-decision`, compare-and-swap, concurrency conflict terminal stop, single-line UTC timestamp rule), `## Reconciling with real state` (with step 3 updated to: `Freshness is decided only by the patch-id check in \`reference/ledger-extensions.md\` (**Verdict freshness**).`), `## Status tags` (all 21 tags including `[paused: budget]` + `Not a terminal stop`), and `## Writes the conductor owns` (all conductor write rules, `stage3-readiness.ts`, interrupted execute recovery, and worker `acknowledged needs-validation` isolation).
  - Keeps inline in `## Approvals`: the opening rule ("An approval counts only when it is recorded here. Chat history is never evidence of approval."), the **Scope** bullet, the quoted operator's words bullet, the accepted-risk bullet, and the `continuous-delivery: yes` + `.delivery/runs/<id>.run-contract.json` bullet.
  - Replaces the three moved blocks with exact pointers preserving existing headings:
    1. Under `### Parallel worker journals` (kept at level 3 under `## Write rules`):
       `For multi-key fan-out worker journals, heartbeats, idle/finished reconciliation, and kept-worktree logging, read **Parallel worker journals** in \`reference/ledger-extensions.md\`. A worker must not search for or mutate the run ledger.`
    2. At the end of `## Approvals`:
       `- For needs-validation acknowledgements, sensitive work-item approach confirmations, and improvement approvals, read **Rare approval templates** in \`reference/ledger-extensions.md\`.`
    3. Under `## Verdict freshness`:
       `A verdict (review, readiness, verify) holds only while the change's patch-id is unchanged. Read **Verdict freshness** in \`reference/ledger-extensions.md\` to compute and compare patch-ids.`
  - `delivery-ledger.md` pointers do not copy `yyyy-mm-ddThh:mm:ssZ`; `LEDGER_TIME_FORMAT` appears in `workflows/delivery-ledger.md` (`## Format` and `## Write rules`) and in `reference/ledger-extensions.md` (`## Rare approval templates`), and in no other Markdown file under `skills/`.
- **`skills/delivery/SKILL.md`**:
  - Under `## Stage boundaries`, keeps `resume-packet.ts build`, `**Query-before-brief.**` (`resume-packet.ts where` and `brief-lint.ts check`, required inline by `workflow-contracts.test.ts` while `skills/delivery/reference/fan-out-brief.md` stays unchanged), and the 5-option handoff list inline.
  - Replaces the 39-line budget checkpoint / pause / `preflight-batch` / `record` / `raise-ceiling` / `confirm` block with:
    `When \`budgetMode\` from \`bun "\${FACTORY_ROOT}/scripts/config.ts"\` is \`report\` or \`enforce\`, read and follow \`reference/budget-gate.md\` before the next stage or worktree batch (and to record worker spend or resume from \`[paused: budget]\`).`
  - Immediately after editing `skills/delivery/SKILL.md`, run `bun factory/scripts/skill-size.ts raise skills/delivery/SKILL.md` so `factory/skill-size-ceilings.json` records `skills/delivery/SKILL.md`'s exact lowered byte size (strictly less than the previous 22,358-byte ceiling). Note: `tasks.md` is mechanically generated from `specs/` by `scripts/generate-tasks.ts`, so implementation follows the exact file list and order in this `design.md`.

### 3. Trajectory fixture updates

- `factory/scripts/trajectory-fixtures/freeze-before-mutate.json`: unchanged (`sdlc-constitution.ts freeze` and `check` stay inline in `skills/delivery/workflows/auto.md`).
- `factory/scripts/trajectory-fixtures/land-through-gate.json`: `workflows` becomes `["skills/delivery/workflows/auto.md", "skills/delivery/reference/auto-land-and-conflicts.md"]` (`forge-provider.ts read` stays in `auto.md`, `forge-provider.ts land` lives in `reference/auto-land-and-conflicts.md`).
- `factory/scripts/trajectory-fixtures/query-before-dispatch.json`: `workflows` becomes `["skills/delivery/reference/auto-fan-out.md", "skills/delivery/reference/fan-out-brief.md"]` (`resume-packet.ts where` lives in `auto-fan-out.md`, `brief-lint.ts check` lives in both).
- `factory/scripts/trajectory-fixtures/spend-before-fan-out.json`: `workflows` becomes `["skills/delivery/reference/auto-fan-out.md", "skills/delivery/reference/budget-gate.md"]` (`config.ts ready-wave` lives in `auto-fan-out.md`, `run-spend.ts preflight-batch` lives in both `auto-fan-out.md` and `budget-gate.md`).

### 4. Test seam decision

- **Modified test files (re-pointed + new pointer and non-duplication assertions):**
  1. `skills/delivery/checks/delivery-specs.test.ts` (runs from checkout and from fresh install via `factory/scripts/installed-contract-suite.test.ts`):
     - Re-point `ready waves` fan-out assertions from `AUTO` to `reference/auto-fan-out.md` and assert `AUTO` `### Choosing a key` points to `reference/auto-fan-out.md`.
     - Re-point `approvalsRules()` and ledger needs-validation checks to `reference/ledger-extensions.md` (`## Rare approval templates`), keeping `CONDUCTOR_WRITES` assertions on `delivery-ledger.md`.
     - Update `no other Markdown file under skills carries the time form` to verify `LEDGER_TIME_FORMAT` is present in both `workflows/delivery-ledger.md` and `reference/ledger-extensions.md`, and in no other Markdown file under `skills/`.
     - Extend `ledger vocabulary` to scan `reference/auto-fan-out.md`, `reference/auto-land-and-conflicts.md`, `reference/ledger-extensions.md`, and `reference/budget-gate.md`.
     - Add explicit tests covering all three scenarios:
       - `auto.md` keeps `## Start`, `## The loop`, and `## Error recovery` inline, points to `reference/auto-fan-out.md` and `reference/auto-land-and-conflicts.md`, and omits the moved command blocks (`forge-provider.ts" land`, `branch-update.ts`, `sandbox-run.ts`, `worker-watch.ts`, `idle-reconcile.ts`, `worktree-close.ts`, `sample-worker-journals.ts`);
       - `delivery-ledger.md` keeps `## Format`, `## Verdict kinds`, `## Status tags`, and `## Writes the conductor owns` inline, points to `reference/ledger-extensions.md`, and omits `git patch-id --stable` and `worker-watch.ts`;
       - `SKILL.md` points `## Stage boundaries` to `reference/budget-gate.md` and omits `run-spend.ts` blocks.
  2. `factory/scripts/workflow-contracts.test.ts`:
     - Add file constants `autoFanOut`, `autoLandAndConflicts`, `ledgerExtensions`, and `budgetGate` under `skills/delivery/reference/`.
     - Re-point the fan-out, worktree-close, worktree-files, worker-watch, sandbox, land, reviewer-settle, awaiting-review, safe-git, sampled-retros, and auto query-before-brief assertions to `autoFanOut` / `autoLandAndConflicts` / `ledgerExtensions`.
     - In `describe("run spend budget gate")`: assert `RUN_SPEND_CHECK_INVOCATION`, `RUN_SPEND_PREFLIGHT_INVOCATION`, `RUN_SPEND_RECORD_INVOCATION`, `RUN_SPEND_RAISE_INVOCATION`, `RUN_SPEND_CONFIRM_INVOCATION`, `[paused: budget]`, `pause`, `decision brief`, `async-answers.md`, and `routingProfiling` on `budgetGate`; assert `RUN_SPEND_PREFLIGHT_INVOCATION`, `RUN_SPEND_RECORD_INVOCATION`, `[paused: budget]`, and `hard ceiling` on `autoFanOut`; assert `reference/budget-gate.md` on `delivery` and `reference/auto-fan-out.md` on `auto`; and keep `[paused: budget]` + `Not a terminal stop` on `ledger`.
  3. `factory/scripts/branch-update.test.ts` and `factory/scripts/conflict-resolver.test.ts`:
     - Re-point doc assertions to `skills/delivery/reference/auto-land-and-conflicts.md` and verify `skills/delivery/workflows/auto.md` points to `reference/auto-land-and-conflicts.md`.
  4. `factory/scripts/idle-reconcile.test.ts` and `factory/scripts/worker-watch.test.ts`:
     - Re-point doc assertions to `skills/delivery/reference/auto-fan-out.md` and verify `skills/delivery/workflows/auto.md` points to `reference/auto-fan-out.md`.
- **Unchanged verification test suites (run as-is, not edited):**
  - `factory/scripts/trajectory-check.test.ts` (proves zero `workflowMismatches` across all five trajectory fixtures), `factory/scripts/skill-quality.test.ts` (proves `auto.md` keeps passing `Start`, `The loop`, and `## Error recovery` checks), `factory/scripts/skill-size.test.ts` (proves `skills/delivery/SKILL.md` passes its lowered ceiling), `factory/scripts/install-packaging.test.ts`, and `factory/scripts/installed-contract-suite.test.ts` (proves fresh installs ship all four new references and pass every delivery spec check).
- **Why this is the smallest complete proof:** It reuses the exact existing unit, contract, trajectory, quality, size, and install-packaging suites with zero new test harnesses or mocks.
- **Coverage limits (what each seam catches and misses):**
  - Catches missing pointers, re-inlined command blocks, drifted script invocations, broken `LEDGER_TIME_FORMAT` containment, `auto.md` step-quality regressions, `SKILL.md` ceiling overruns, and missing files in fresh installs.
  - Does not measure live LLM prompt token consumption or execute an end-to-end multi-key cloud fan-out (out of scope because no runtime script logic changes).

## Rejected alternatives

- **Create one reference file per small moved block (e.g., separate files for `journal-sampling.md`, `patch-id.md`, `worker-journals.md`, `rare-approvals.md`, `sandbox.md`):** Rejected because several blocks are 400–1,400 bytes, creating trivial micro-references and increasing on-demand file-read overhead; grouping by cohesive trigger (`auto-fan-out.md`, `auto-land-and-conflicts.md`, `ledger-extensions.md`, `budget-gate.md`) keeps every reference 2–10 KB and matches the pack's reference-sizing direction.
- **Keep `auto.md` in `query-before-dispatch.json` and `spend-before-fan-out.json` while leaving duplicate script invocations in `auto.md`:** Rejected because keeping duplicate command invocations in `auto.md` defeats the cold-start reduction and creates two sources of truth that can drift; updating the trajectory fixtures' `workflows` arrays keeps `workflowMismatches` strict against the true canonical reference files.
- **Replace `<yyyy-mm-ddThh:mm:ssZ>` with a vague `<UTC time>` placeholder in `reference/ledger-extensions.md`:** Rejected because `delivery-specs.test.ts` explicitly verifies the exact `- <yyyy-mm-ddThh:mm:ssZ> !<iid> — acknowledged needs-validation <id> — <who> — "<operator's words>"` template against `LEDGER_TIME_FORMAT`; allowing strictly the ledger pair (`workflows/delivery-ledger.md` and `reference/ledger-extensions.md`) preserves exact copy-pasteable templates while preventing drift in every other skill file.

## Risks / Trade-offs

- **Broad contract test touch surface** (`delivery-specs.test.ts`, `workflow-contracts.test.ts`, and four script test files) → Keep every existing behavioral invariant asserted on the extracted reference file and assert the pointer in the source file so no gate is weakened.
- **Potential merge overlap with concurrent pack slices (`!73`, `!74`)** → Limit edits in `skills/delivery/SKILL.md` strictly to `## Stage boundaries` (disjoint from frontmatter and `## Checkpoint policy`), avoid editing `release-readiness.md` or `bounced-tickets.md`, and keep every extracted command verbatim.
- **Fresh-install packaging** → Run the full `factory` test suite including `installed-contract-suite.test.ts` and `install-packaging.test.ts` to confirm all four new `skills/delivery/reference/*.md` files install and pass all contract tests from an installed tree.
