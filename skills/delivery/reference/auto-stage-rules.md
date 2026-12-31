# Auto stage rules

Read this reference when freezing a run contract, tracking review rounds past `maxReviewRounds`, publishing an archive change, handling needs-validation worker boundaries, or running under permissive autonomy.

## Frozen run contract input

The freeze input for `scripts/sdlc-constitution.ts freeze <draft.json>` is version 1 and contains:
- `runId`, `planVersion`, `goal`, `scope`, `nonGoals`
- `tickets` (`key`, `title`, one to three `acceptance` criteria, `blockedBy`)
- `permittedWrites` (include `change-land` so auto may land approved, green changes; a contract frozen without it leaves every merge to the operator)
- every `humanOwned` boundary
- `approval` (`who`, exact `words`, ISO `at`)
- `level` when the invocation named `min` or `max` (see `reference/levels.md`)
- `autonomy: "permissive"` only when the operator opts in; absent means `strict`, and `thread-resolve` in `permittedWrites` needs it (see `reference/permissive-autonomy.md`)

A later plan also records `supersedesHash`, `reason`, and `affectedInvariant`. For an existing approved run without `.delivery/runs/<id>.run-contract.json`, reconstruct the draft from durable ticket, dependency, acceptance, approval, and ledger artifacts, then freeze it before progressing; stop if those artifacts do not prove the exact scope.

When the plan is approved, ask once whether an infrastructure CI failure may be retried once. Record the answer as `ciRetry: { "infrastructure": 1 }` or `{ "infrastructure": 0 }`. A contract without `ciRetry` allows no retry, so every CI failure goes to the operator. A test failure is never retried, whatever the answer.

## Permissive autonomy

Under `autonomy: "permissive"`, follow `reference/permissive-autonomy.md`. Auto resolves a verified thread only through `forge-provider.ts resolve-thread`, and may pass a reversible, non-blocking pause after appending a Decision that names it. It still stops fail-closed on a failed deterministic gate (Commandment 7), a Commandment 10 safety floor (security, auth, crypto, validation, data protection, or a red zone), and an unapproved merge: `land` still needs a person's approval on the forge.

## Review rounds and model escalation

After `/execute` opens a non-draft MR, Stage 3 runs `scripts/mr-comment-wait.ts <change.json> <discussions.json> [<opened-at-iso>]` before the first review pass, waiting up to `mrCommentWaitMinutes` (`MR_COMMENT_WAIT_MINUTES`, default 30) for external MR comments (proceeding earlier as soon as any external comment arrives). Review, then one batched `/address-comments` round (covering both review findings and external MR comments), then one delta review counts as one round. After `maxReviewRounds` rounds (`MAX_REVIEW_ROUNDS`, default 3; the run level sets 2 at `min` and 4 at `max`) without `[ready !N]`, stop and ask the operator how to proceed.

`/address-comments` records every round in `.review/<changeName>/review-rounds.json` with `review-rounds.ts`, in auto and in single steps. A bug that breaks an assumption an earlier round already broke gets a premise check before any patch, and the same assumption again after that check stops for the operator.

`review-rounds.ts record` refuses a round past `maxReviewRounds` until the operator approves that exact round: record their words in the ledger's Approvals and with:

```
bun "${FACTORY_ROOT}/scripts/review-rounds.ts" allow <review-rounds.json> <round> <approval.json>
```

Unanswered comments are answered by one `/address-comments` round that takes every open comment on the change together, never one round per thread, and that round counts as one review round. From round `MODEL_ESCALATE_AFTER_ROUNDS` (default 2), and from fix attempt `MODEL_ESCALATE_AFTER_FIX_ATTEMPTS` (default 2), `select-model.ts implement` moves to opus so later rounds use the next model tier before the hard stop.

## Archive publication

Resolve the change with `factory/scripts/find-change.ts`; exactly one match is required, so `ABC-1234` can never select `ABC-12345`. If it is already under `openspec/changes/archive/`, skip the archive. Otherwise run `/openspec-archive <change-name>` under the run's continuous authorization.

Commit and push the archive through the repository's normal protected-branch path; open a follow-up change request when direct push is unavailable. That change lands through the same gate with `kind: "archive"`, which needs no readiness verdict but stops if any file is outside `openspec/`. Archive publication may wait for its approval, but it does not block deployed verification, retro, or improvement preparation for the already-merged product change.

## Needs-validation worker boundary

When an open item exists beside a comment or code blocker, classify `address` first; the fix loop ends in another readiness run, which reaches `acknowledgement` once the item is the only reason left. Neither a risk acceptance nor `continuous-delivery: yes` clears a needs-validation item; only the operator's acknowledgement does, and the coordinator records it.

A worker never writes `acknowledged needs-validation` and never reads the run ledger for this gate. It stops at an open item and reports each item's id, missing fact, and owner check. The coordinator asks the operator, records the Approvals line on the operator's own words, and never copies a line with that phrase out of a worker journal.
