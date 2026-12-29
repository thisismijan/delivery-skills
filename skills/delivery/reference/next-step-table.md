# Next-step status table

Read this when you need the next step for a ledger status, such as the `Next:` line of a single step or a step of `auto`.

### Next step by status

| Status | Next step | Asks the operator |
|--------|-----------|-------------------|
| no ledger yet | Discovery if the idea names no destination, otherwise groom | Discovery's yes, or groom's own gates |
| `[discovering]` | Resume discovery | The one-pager yes |
| `[discovered]` | Groom from the approved one-pager and its source artifacts | Groom's own gates |
| `[triage: needs-info]` | Nothing until the reporter answers | Nothing; it is waiting on the reporter |
| `[triage: ready]` | Draft | Nothing |
| `[triage: wont-fix]` | Nothing | Nothing; the key is done |
| `[triage: duplicate <KEY>]` | Nothing | Nothing; the key is done |
| `[groomed]` | Draft, once every blocker is `[merged !N]` or later | Nothing |
| `[drafted]` | Execute | Nothing |
| `[executing]` | Recover: on a matching open MR, wait up to 30m via `mr-comment-wait.ts` then review; wait while a live owner builds; resume execute directly after interruption under continuous authorization | Nothing |
| `[reviewed-blocked !N]` | Address all comments (findings and MR comments), then review the new head | Nothing |
| `[addressed !N]` | Review the new head (delta) | Nothing |
| `[ready !N]` | Release readiness, which reads the comments on the change before any GO | Nothing |
| `[no-go !N]` | Classify the readiness blockers: address code/comment blockers (every unanswered comment on the change is a comment blocker, fixed in one batched round) then run ship again; wait on the pipeline; update a conflicted branch as **Land** says; ask only for operator-owned risk acceptance, or for the operator to acknowledge a needs-validation fact when it is the only blocker left | Whether to accept an operator-owned risk, or to acknowledge a needs-validation item |
| `[go !N]` | Before landing, read the comments on the change again, then land it (see **Land**). `landed` sets `[merged !N]`; `wait` sets `[waiting: <reason>]`; `stop` sets `[no-go !N]` for a new comment or a moved head, otherwise `[stopped: <reason>]` | Nothing; a person approves the change on the forge |
| `[merged !N]` | Follow `pipeline-monitoring.md` for the exact merged revision; after the default-branch pipeline passes, archive, wait for deploy, then verify | Nothing |
| `[verified !N]` | The key is done. Choose the next key; when none is left, retro | Nothing |
| `[regressed !N]` | Nothing. Show the rollback recommendation or the bug report | Nothing; the operator decides |
| `[retro done]` | Prepare an improvement candidate for any accepted lesson targeting delivery; otherwise the run is done | Installing the exact candidate |
| `[stopped: <reason>]` | Nothing. Never retry | Nothing; show the next command from Stops |
| `[waiting: <what>]` | Check whether it has arrived, then carry on or keep waiting | Nothing new |
| `[paused: budget]` | Wait for a budget Approval that raises the ceiling or confirms continuation, apply it with `scripts/run-spend.ts raise-ceiling` or `confirm`, then resume from the ledger; never treat as a terminal stop | Whether to raise the limit, continue (soft or unmeasured only), or stop |

Idle-worker `[stopped: <reason>]` (reason `worker idle`) only: operator-approved recovery via `scripts/idle-recovery.ts` (`reference/auto-fan-out.md`).
