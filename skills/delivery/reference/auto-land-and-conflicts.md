# Auto land gate and conflict update

Read this reference at `[go !N]` before landing a change, or when land or readiness stops solely because the change has conflicts.

## Land

At `[go !N]`, read the comments on the change again. Then write the land input and run, under the run's continuous authorization:

```
bun "$FACTORY_ROOT/scripts/forge-provider.ts" land <land-input.json>
```

The input names `ref`, the `headRevision` the GO was given at, `kind` (`change`), `ticketKey`, `ledgerPath`, `runContractPath`, `readNoteIds` (every comment id readiness read), and `approved: true`. The command re-reads the change, its approvals, and its comments, and merges only when all of these hold at that one head: open and not a draft; approved by at least one person with every approval rule met; the latest pipeline passed; no conflicts; no comment readiness did not see; a readiness GO at that head in the ledger; `continuous-delivery: yes` in the ledger; a run contract that permits `change-land` for the ticket; and reviewers have settled. Reviewers have settled when no reviewer comment is waiting for a reply, and either every reviewer who commented approved the current head after the last reply, or `reviewSettleMinutes` (`REVIEW_SETTLE_MINUTES`, default 30) reviewing minutes have passed since the latest of leaving draft, the last push, and the last comment. Minutes inside `REVIEW_QUIET_HOURS` do not count, so a change that leaves draft overnight waits for the reviewers' morning pass. Not settled yet is a `wait` with the time it settles; a reviewer comment with no reply, or a forge that cannot report the change's history, approvals, or comment times, is a `stop` with a plain reason for the operator. It squash-merges with the head as a guard and removes the source branch where the forge supports it. Exit 0 is `landed` with the merged revision, 3 is `wait` or `queued`, and 1 is `stop`; each prints plain reasons. `queued` (`merged: false`, `queued: true`) means the forge put the change in its merge queue or train: it is not merged, so keep waiting, never set `[merged !N]` or start archive, and read the change again until its state is merged. If the target moved since the review, first run `bun "$FACTORY_ROOT/scripts/trunk-impact.ts" <impact.json>` with `branchFiles`, `trunkFiles`, `deletedOrRenamedSymbols`, and `trunkDiffText`. It classifies the move as `disjoint`, `lockfile-only`, `overlapping-or-ci-config`, or `caller-or-dependency`; exit 3 means rebase and a delta review are needed before land. Pass its `kind` and `requiresReReview` as `trunkImpact` in the land input, plus `rebaseAttempts` and optional `maxRebaseAttempts` (default 3): at the cap land stops for a person instead of rebasing again. Record the decision and reasons in the ledger. `land` runs only through the executable adapter; with session tools only, the merge stays the operator's. Never set the change to merge when its pipeline succeeds, and never merge any other way.

## Conflict update

When the only stop reason is "The change has conflicts." (from land or from readiness), bring the branch up to date in the change's worktree, checked out at the head the stop was read at:

```
bun "${FACTORY_ROOT}/scripts/branch-update.ts" update <worktree> <branch> <target> <expected-head>
```

It squashes the change's commits into one, keeping the oldest commit's message, rebases that onto the target, and force-pushes with the expected head as the lease. Exit 0 needs no agent. Exit 3 leaves the rebase stopped on real conflicts: dispatch one agent to resolve the listed files, the `conflict-resolver` subagent with the conflicted files and the change's OpenSpec change, plus the caller sweep from `trunk-impact.ts` (symbols the change deleted or renamed, with target lines that newly use them). When its handoff lists anything under **Could not keep**, or a conflict marker remains, abort the rebase and stop for a person. That includes any newly added target caller of a deleted or renamed symbol: surface it and never push it. Otherwise continue the rebase, then run `bun "${FACTORY_ROOT}/scripts/branch-update.ts" push <worktree> <branch> <expected-head>`. Exit 4 means the remote branch moved since it was read: stop with that reason and never push over it. Exit 1 stops with its reason. After a push, set the key to `[addressed !N]`, rerun the green gate on the new head and review again; the review scope makes it a delta review. Readiness and land then run on the new head; the old GO never carries over. Never update the target branch.
