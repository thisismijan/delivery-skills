# Delivery ledger extensions

Read this reference when a run uses multi-key parallel worker journals, records a rare approval template, or checks verdict freshness with `git patch-id`.

## Parallel worker journals

An auto fan-out has one coordinator and one journal per key. The coordinator reserves the wave in the run ledger before dispatch and remains the only run ledger writer. Each worker receives the reserved generation and key row, then writes only the path in `DELIVERY_WORKER_JOURNAL` under `<state-root>/workers/<run-id>/`. It uses `ledger-store.ts` against that worker directory for durable compare-and-swap writes. A worker must not search for or mutate the run ledger.

The journal records stage status, MR iid, full commit SHAs, gate artifacts, stops, and decisions for that key. After all workers settle, the coordinator validates each journal against git and the forge and applies the wave's key updates to the run ledger in one compare-and-swap write. Missing or conflicting evidence stops only that key. Worker prose is never merged into the ledger.

A worker writes its journal at every step boundary and around any long command, so each write is a heartbeat. When `worker-watch.ts` reports a worker idle, the coordinator records `worker <KEY> idle for <N> minutes; stopped` in Decisions and applies nothing that worker writes afterwards. When `idle-reconcile.ts` proves the key's open change is the worker's own, the key goes to `[executing]` with that change instead, and the next run reviews it. A worker whose journal row ends in a terminal status is finished, not idle, even when its process has not exited: the coordinator reconciles it and then ends it.

When the coordinator closes a worker's worktree with `worktree-close.ts` and it is kept, the coordinator appends `kept worktree <path> for <KEY>: <reasons>` to Decisions. `/delivery status` lists every kept worktree that still exists, so nothing uncommitted or unpushed is forgotten.

## Rare approval templates

- A needs-validation acknowledgement is an approval. Its line is `- <yyyy-mm-ddThh:mm:ssZ> !<iid> — acknowledged needs-validation <id> — <who> — "<operator's words>"`, where `<id>` is the item id the readiness command prints. The scope is the merge request, not a head, so the line still counts after a push. Only the operator's own words in the conversation record it. `continuous-delivery: yes` never authorizes it, and a risk acceptance does not stand in for it. It records that the owner saw the fact and the check, not that the risk is gone. A worker never writes `acknowledged needs-validation` and never reads the run ledger for this gate. The coordinator records the line from the operator's words, and never copies a line that has the phrase out of a worker journal when it reconciles; it reads the worker's open items as evidence.
- An approach confirmation for a sensitive work item is an approval. Its line is `- <yyyy-mm-ddThh:mm:ssZ> <KEY> — <subject> approach confirmed <the approach> — <who> — "<operator's words>"`. The scope is the key alone, and the approved text holds the phrase `approach confirmed` and the approach the person confirmed. Only the operator's own words record it; `continuous-delivery: yes`, a plan approval, or a line for another key never stands in for it. Draft feasibility reads it as the draft skill's `reference/bounced-tickets.md` says. A worker never writes it and never reads the run ledger for it: the coordinator passes the key's lines to the worker with `scripts/feasibility-approval.ts extract`.
- An improvement approval is valid only when the operator invokes `/delivery improve apply <candidate>` or `/delivery improve rollback <version>`. Scope includes that exact id and the full baseline hash from its manifest. Accepting a retro proposal, saying “yes” without the id, or running `/delivery auto` is not installation approval.

## Verdict freshness

A verdict (review, readiness, verify) is given on one exact change. It stays valid only while that change is unchanged.

Compute the patch-id of an MR from local git, without the forge:

```bash
git fetch origin <target_branch> <source_branch>
base=$(git merge-base origin/<target_branch> origin/<source_branch>)
head=$(git rev-parse origin/<source_branch>)
patch=$(git diff "$base" "$head" | git patch-id --stable | cut -d' ' -f1)
```

Record `head`, `base`, and `patch` in the Verdicts table. Later, recompute and compare:

| Head | Patch-id | The verdict |
|------|----------|-------------|
| same | same | holds |
| different | same | holds for the code. Re-check the pipeline and mergeability at the new head; they can change after a rebase |
| any | different | is void. Re-run the stage that gave it |

An empty diff (`patch` is empty) is a terminal stop: the MR has nothing to judge.
