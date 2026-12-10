# Budget gate

Read this reference at a stage boundary or before a worktree batch when `budgetMode` from `bun "${FACTORY_ROOT}/scripts/config.ts"` is `report` or `enforce`, or when resuming from `[paused: budget]`.

## Budget checkpoint

Run the budget checkpoint before the next stage or the next worktree batch:

`scripts/run-spend.ts check <repo-root> <run-id>`

```
bun "${FACTORY_ROOT}/scripts/run-spend.ts" check <repo-root> <run-id>
```

In `report` mode, print the labelled spend brief and continue. In `enforce` mode, a soft or hard pause writes `[paused: budget]`, records an Approvals-style ledger entry, emits the human decision brief choose phase (carry on for soft only, raise the limit, or stop) with the spend source label, and ends the turn per `reference/async-answers.md`. Never stop, kill, or discard run artifacts for budget alone.

## Batch preflight

Before a fan-out batch in `enforce` mode, also run `scripts/run-spend.ts preflight-batch <repo-root> <run-id> <tiers-json>`:

```
bun "${FACTORY_ROOT}/scripts/run-spend.ts" preflight-batch <repo-root> <run-id> <tiers-json>
```

Pause before dispatching any agent in that batch when the estimate would cross the ceiling. Auto honours the hard ceiling the same way.

## Recording spend and resuming after approval

Spend usage capture for this gate is always on when mode is `report` or `enforce` and does not require `routingProfiling` to be `always`. After each stage worker or worktree dispatch finishes, record its usage with `scripts/run-spend.ts record <repo-root> <run-id> <tier> [usage-json]`:

```
bun "${FACTORY_ROOT}/scripts/run-spend.ts" record <repo-root> <run-id> <tier> [usage-json]
```

Pass the `capture-usage.ts` finish JSON when host figures exist; omit the file to append a labelled dispatch estimate. A positive `BUDGET_LIMIT` is required to create or update the spend file. After a budget Approval, apply it before resume: `scripts/run-spend.ts raise-ceiling <repo-root> <run-id> <new-ceiling>` or `scripts/run-spend.ts confirm <repo-root> <run-id>` (soft or unmeasured; hard needs a raised limit), then set `budgetApproval` for `next-action.ts`.
