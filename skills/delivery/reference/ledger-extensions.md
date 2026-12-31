# Delivery ledger extensions

Read this reference when a run uses multi-key parallel worker journals, records a rare approval template, checks verdict freshness with `git patch-id`, or audits its decision trail before handback.

## Parallel worker journals

An auto fan-out has one coordinator and one journal per key. The coordinator reserves the wave in the run ledger before dispatch and remains the only run ledger writer. Each worker receives the reserved generation and key row, then writes only the path in `DELIVERY_WORKER_JOURNAL` under `<state-root>/workers/<run-id>/`. It uses `ledger-store.ts` against that worker directory for durable compare-and-swap writes. A worker must not search for or mutate the run ledger.

The journal records stage status, MR iid, full commit SHAs, gate artifacts, stops, and decisions for that key. After all workers settle, the coordinator validates each journal against git and the forge and applies the wave's key updates to the run ledger in one compare-and-swap write. Missing or conflicting evidence stops only that key. Worker prose is never merged into the ledger.

A worker writes its journal at every step boundary and around any long command, so each write is a heartbeat. When `worker-watch.ts` reports a worker idle, the coordinator records `worker <KEY> idle for <N> minutes; stopped` in Decisions and applies nothing that worker writes afterwards. When `idle-reconcile.ts` proves the key's open change is the worker's own, the key goes to `[executing]` with that change instead, and the next run reviews it. A worker whose journal row ends in a terminal status is finished, not idle, even when its process has not exited: the coordinator reconciles it and then ends it.

When the coordinator closes a worker's worktree with `worktree-close.ts` and it is kept, the coordinator appends `kept worktree <path> for <KEY>: <reasons>` to Decisions. `/delivery status` lists every kept worktree that still exists, so nothing uncommitted or unpushed is forgotten. To resume a key stopped as `[stopped: <reason>]` with reason `worker idle` from a preserved worktree or approved spec after verifying no active worker and no open change, run `scripts/idle-recovery.ts check` and, after explicit operator confirmation, `scripts/idle-recovery.ts apply` to record the Approvals line and transition the key to `[executing]` atomically via compare-and-swap.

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

## State directories and attributed appends

- Self-improvement candidates and rollback copies live under the same state root (`<target repo>/.delivery/` or `DELIVERY_STATE_ROOT`), in `candidates/` and `versions/`. Ledgers link to their manifests; they never copy patches or evaluation output into Lessons. Leftover skill-local copies are reported by `/delivery improve status` with their destination under this state root and are never installed from beside the skill.
- Resume packets live under the same state root in `packets/<run-id>.md`. A packet is a derived copy of what a new session needs and never replaces the ledger.
- Optional host and resolved model attribution is recorded on **Verdicts** (trailing `Host` and `Model` columns) and **Decisions** (trailing `[host=<host> model=<model>]`, omitting either field if unavailable). Resolve `host` from `runtime-manifest.json`'s `adapter` field (or `unknown` when absent). Legacy rows without `Host` or `Model` remain valid.
- Atomic attributed appends:
  - `bun "${FACTORY_ROOT}/scripts/ledger-store.ts" append-verdict <root> <id> <expected-generation> <verdict.json> [--host <host>] [--model <model>] [--manifest "${FACTORY_ROOT}/runtime-manifest.json"]`
  - `bun "${FACTORY_ROOT}/scripts/ledger-store.ts" append-decision <root> <id> <expected-generation> <entry> [--host <host>] [--model <model>] [--manifest "${FACTORY_ROOT}/runtime-manifest.json"]`
- Lock recovery (`scripts/ledger-store.ts recover <root> <id>`) clears only a lock whose owner is gone on this host; a live owner, foreign host, or unreadable owner record is left in place.

## Decision-trail audit and Attention scan

An unattended run can record a Decisions line or a Verdicts row that the transcript does not support. `scripts/decision-trail-audit.ts` reads the ledger and the exported transcript and compares them. It never edits or deletes a ledger line.

- `check <ledger.md> <transcript.json> [--json]` prints each discrepancy. Exit 0 means the trail agrees. Exit 3 means at least one discrepancy.
- `append-superseding <root> <id> <expected-generation> <transcript.json> [--host <host>] [--model <model>]` appends one `superseding audit: <detail>` line per new discrepancy through the attributed Decisions append. A stale generation exits 4 and writes nothing. A repeat run adds no line it already added.

It reports a claimed file change with no matching write, a claimed passing gate or script run with no matching command or with a failing last run, a verdict row for a head the transcript never touched or that a blocking verdict contradicts, and a change in the transcript that no Decisions line records. Paths under `.delivery/` and `.review/` are not counted as unrecorded changes. The match is a cheap text check, so a superseding line marks a record as unverified. It does not prove the record false.

Before handback, run the cheap cross-vendor scan. `attention-plan <worker-model> <inventory.json> [--auditor <model>]` picks a fast or standard model whose family differs from the worker's, using the model catalogue. It fails closed with exit 3 when the worker family is unknown, when a proposed auditor shares the worker's family or is not advertised, or when no other family is available. `attention <ledger.md> <transcript.json> <worker-model> <inventory.json> [--auditor <model>] [--tsv-pointer <text>]` prints a short `### Attention` section: discrepancies, unresolved stops, high-risk decisions, the auditor, and the export pointer. Put that section at the top of the handback. The auditor model only reads the section and the files it names. It records nothing.

For a spreadsheet, `view-export.ts <view> <repo-root> --format tsv` prints the same snapshot as a `path` and `value` table. A cell that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return, or with a double quote, gets a leading apostrophe. Tabs, backslashes, and line breaks inside a cell are written as `\t`, `\\`, and `\n`, so a cell never ends its column or row. Withheld text stays withheld, and JSON stays the default format. Files on disk remain the only source of truth.
