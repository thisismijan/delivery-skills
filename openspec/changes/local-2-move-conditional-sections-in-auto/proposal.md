## Why

`skills/delivery/workflows/auto.md` (29,259 bytes), `skills/delivery/workflows/delivery-ledger.md` (16,659 bytes), and `skills/delivery/SKILL.md` (22,358 bytes) are loaded on common single-ticket delivery runs even though large portions describe rare conditional paths: multi-key worktree fan-out, sandboxed worker execution, idle worker reconciliation, journal sampling, land and conflict-update procedures, parallel worker journals, rare approval templates, patch-id freshness snippets, and budget ceiling-pause enforcement. Moving those conditional procedures into bundled on-demand references under `skills/delivery/reference/` reduces cold-start context for ordinary runs while keeping every rule, script invocation, and gate intact.

## What Changes

- Extract conditional `auto.md` procedures into two bundled references under `skills/delivery/reference/`:
  - `skills/delivery/reference/auto-fan-out.md` (new): multi-key fan-out wave sizing (`ready-wave`, `maxParallelWorktrees`, `maxAwaitingReview`, `preflight-batch`), detached worktree setup and `worktree-files.ts`, sandbox execution (`sandbox-run.ts` and safe git flags), query-before-brief (`resume-packet.ts where` and `brief-lint.ts check`), batch monitoring (`worker-watch.ts`, `idle-reconcile.ts`, finished-worker Exit 4 reconciliation, `run-spend.ts record`), `worktree-close.ts`, and sampled failure retros (`sample-worker-journals.ts`).
  - `skills/delivery/reference/auto-land-and-conflicts.md` (new): the `forge-provider.ts land` gate and reviewer-settle procedure, plus `branch-update.ts` and `conflict-resolver` conflict-update procedure.
  - Leave crisp one-line pointers in `skills/delivery/workflows/auto.md` while keeping `## Start`, `## The loop`, `## Error recovery`, `## When to ask`, `## Waiting`, `## Ledger writes`, `## Terminal stops`, `## Papercut after one failed recovery` (`### After friction` and the `### Sampled failure retros` pointer), and `## Never` inline.
- Extract conditional `delivery-ledger.md` blocks into `skills/delivery/reference/ledger-extensions.md` (new):
  - `## Parallel worker journals` (heartbeat, idle/finished reconciliation, kept-worktree logging),
  - `## Rare approval templates` (needs-validation acknowledgement, sensitive work-item approach confirmation with `feasibility-approval.ts extract`, and improvement approval scope/id/baseline rules),
  - `## Verdict freshness` (the `git patch-id --stable` snippet, Head/Patch-id comparison table, and empty-diff terminal stop).
  - Leave crisp one-line pointers in `skills/delivery/workflows/delivery-ledger.md` while keeping `## Location and identity`, `## Format`, `## Verdict kinds`, `## Write rules`, `## Reconciling with real state`, core `## Approvals` rules (`continuous-delivery: yes` and `.delivery/runs/<id>.run-contract.json`), `## Status tags`, and `## Writes the conductor owns` inline.
- Extract budget checkpoint, ceiling-pause (`[paused: budget]`), `preflight-batch`, spend recording, and approval-resume details out of `skills/delivery/SKILL.md` (`## Stage boundaries`) into `skills/delivery/reference/budget-gate.md` (new), leaving a concise pointer in `skills/delivery/SKILL.md`, and lower the `"skills/delivery/SKILL.md"` ceiling in `factory/skill-size-ceilings.json` to match its new byte size.
- Update the three affected trajectory fixtures (`land-through-gate.json`, `query-before-dispatch.json`, `spend-before-fan-out.json`) so their `workflows` arrays point to the bundled reference files that now hold those mandated script invocations.
- Update contract tests in `skills/delivery/checks/delivery-specs.test.ts`, `factory/scripts/workflow-contracts.test.ts`, `factory/scripts/branch-update.test.ts`, `factory/scripts/conflict-resolver.test.ts`, `factory/scripts/idle-reconcile.test.ts`, and `factory/scripts/worker-watch.test.ts` to assert both that every extracted rule lives in its bundled reference and that the source files point to those references without duplicating the extracted blocks inline.

### Out of Scope

- Changing runtime logic of budget enforcement, worktree fan-out, sandbox execution, idle reconciliation, land gating, or branch conflict update scripts.
- Modifying the Next-step status table (`reference/next-step-table.md`), stage loop order, or `SDLC-CONSTITUTION.md` / `sdlc-constitution.json`.
- Adding byte ceilings for workflow files or subagent prompts (handled in a later slice).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delivery-native-workflow`: move rare conditional procedures from `skills/delivery/workflows/auto.md`, `skills/delivery/workflows/delivery-ledger.md`, and `skills/delivery/SKILL.md` into bundled on-demand references under `skills/delivery/reference/`, update trajectory fixtures to track those references, and lower the recorded byte ceiling of `skills/delivery/SKILL.md`.

## Impact

- `skills/delivery/reference/auto-fan-out.md` (new)
- `skills/delivery/reference/auto-land-and-conflicts.md` (new)
- `skills/delivery/reference/ledger-extensions.md` (new)
- `skills/delivery/reference/budget-gate.md` (new)
- `skills/delivery/workflows/auto.md`
- `skills/delivery/workflows/delivery-ledger.md`
- `skills/delivery/SKILL.md`
- `factory/skill-size-ceilings.json`
- `factory/scripts/trajectory-fixtures/land-through-gate.json`
- `factory/scripts/trajectory-fixtures/query-before-dispatch.json`
- `factory/scripts/trajectory-fixtures/spend-before-fan-out.json`
- `skills/delivery/checks/delivery-specs.test.ts`
- `factory/scripts/workflow-contracts.test.ts`
- `factory/scripts/branch-update.test.ts`
- `factory/scripts/conflict-resolver.test.ts`
- `factory/scripts/idle-reconcile.test.ts`
- `factory/scripts/worker-watch.test.ts`
