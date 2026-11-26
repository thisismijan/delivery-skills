# Pipeline monitoring

This workflow watches two separate integration points:

1. the open change pipeline at its exact head revision; and
2. after merge (a human merge or auto's gated land), the default-branch pipeline at the exact merged
   revision.

It waits through host event subscriptions when they exist. It never busy-polls,
merges, retries provider jobs blindly, rewrites history, or treats a branch's
latest pipeline as evidence for another revision.

## Observe

### Open change

Write `{ "ref": "<ref>" }` and run `forge-provider.ts read`. Require normalized
pipeline evidence with `current: true`. Bind the observation to
`revisions.head`.

### Default branch after merge

Read the merged change again. Require `state: "merged"` and
`revisions.merged`. Write `{ "revision": "<merged revision>" }` and run:

```text
bun "${FACTORY_ROOT}/scripts/forge-provider.ts" pipeline "<repoRoot>" \
  "${FACTORY_ROOT}/runtime-manifest.json" <pipeline-input.json>
```

The result must name the requested revision, and any available nested pipeline
must name that same revision. Missing, stale, or malformed evidence never
counts as success.

## Wait without polling

If the pipeline is absent, queued, pending, preparing, or running:

1. Record `[waiting: <what>]` with `pipeline <revision>` as the value, plus the
   forge URL when available. Verify the ledger line is present by re-reading it.
2. If the host exposes a CI event subscription for this forge and branch, reuse
   an existing matching subscription or create one. For an open change,
   subscribe to both CI completion and change merge/close activity. For the
   default branch, subscribe to CI for the merged revision or default branch.
   Verify the subscription is listed by the host before ending the turn.
3. End the turn. On wake, re-read normalized forge evidence with `forge-provider.ts read`
   (or `pipeline`); event payloads are hints, not authority.
4. If no subscription exists, end the turn with `/delivery auto <KEY>` as the
   resume command. A later invocation observes once again.
   Verify the final message states that resume command.

Never sleep, loop, or repeatedly call status APIs in one turn.

## Route a terminal result

Run `pipeline-route.ts` with the phase, exact-revision evidence, attribution,
attempt, `maxFixAttempts`, and whether the repair is inside the frozen run
contract.

### Success

- Open change: continue release readiness.
- Default branch: record the successful merged revision, archive when needed,
  then wait for deployment and run post-merge verification.

### Retry an infrastructure failure once

For a failed open-change pipeline, write
`{ "ref": "<ref>", "headRevision": "<head>", "ticketKey": "<KEY>", "runContractPath": "<run-contract.json>", "approved": true }`
and run:

```text
bun "${FACTORY_ROOT}/scripts/forge-provider.ts" retry "<repoRoot>" \
  "${FACTORY_ROOT}/runtime-manifest.json" <retry-input.json>
```

It reads the failed jobs at that head and decides from them. It retries only
when the run contract's `ciRetry.infrastructure` is 1, every failed job is
known infrastructure (a forge-reported runner, API, or image-pull failure, or
a log showing a registry, certificate, network, or disk failure), none is a
deploy job, and none has been retried already. Train jobs cannot be retried, so
a failed train pipeline is re-added to the merge train instead.

- Exit 0, `retried`: record a Decision naming the retried jobs, then wait for
  the new run as above.
- Exit 1, `stop`: record its reasons and continue with failure diagnosis. A
  test failure, an unknown failure, or an infrastructure failure that repeats
  after its retry goes to the operator.
- An adapter without `failures` or `retry` fails the command. Treat that as a
  stop for the operator, never as permission to retry another way.

### Failure diagnosis

Diagnosis is offloaded only for a failed pipeline whose evidence names the exact
revision (`revisions.head` for an open change, `revisions.merged` for the
default branch). A running, pending, or successful pipeline never dispatches a
diagnosis worker; it keeps the wait or continue path above.

Dispatch one standard-tier, read-only diagnosis worker. Pass it the exact
revision, the forge pipeline URL, the failed job names, and the evidence paths
(for example the `forge-provider.ts failures` output file). Do not paste raw job
logs into the conductor prompt or the worker brief; the worker reads the logs
from those paths itself. It may re-run the smallest relevant command locally. It
returns the bounded envelope `{ summary, facts, evidencePaths, truncated }`
plus one classification hint, and writes overflow to a file listed in
`evidencePaths`. Check the return before use:

```text
bun "${FACTORY_ROOT}/scripts/worker-result-bounds.ts" check \
  --root "<state-root>" --root "<worker-journal-dir>" <diagnosis-result.json>
```

The diagnosis runs whether or not `routingProfiling` is enabled, starts no
profile controller, and never replaces the frontier holdout review.

The hint is advisory. `pipeline-route.ts` stays authoritative for retry, fix
forward, escalate, or continue; when the hint and the route script disagree, the
route script wins and no retry runs from the hint alone. A malformed or
oversized return (non-zero exit from the check) is incomplete: record it, do not
retry the worker, and do not retry or fix forward from it. Escalate with the
exact revision instead.

Classify only from evidence:

- **Attributable:** the changed code, tests, configuration, or migration caused
  the failure.
- **Transient:** infrastructure, runner, network, quota, or a demonstrated
  flaky check failed independently of the patch.
- **Unrelated:** another revision or component caused it.
- **Unknown:** evidence cannot distinguish the cause.

Do not infer attribution from timing alone.

### Fix forward

Only an attributable failure, inside the frozen run contract, and below
`maxFixAttempts` may fix forward.

- **Open change:** repair the existing branch. Re-run every invalidated green,
  review, and readiness gate, push the new head, then monitor that exact head.
- **Default branch:** never revert or push directly to the protected branch.
  Create one recovery branch and a new draft change tied to the failed merged
  revision. Keep the original acceptance criteria and permitted writes. Run
  draft, execute, dual review, and release readiness normally. A human still
  merges it.

A repair that adds scope, goals, acceptance criteria, work items, or permitted
writes needs a superseding run contract and explicit plan approval.

### Escalate

Escalate with the exact revision, failed checks, sanitized evidence, local
reproduction result, attribution, and recommended owner when:

- the failure is transient, unrelated, or unknown;
- a retry is needed but the `retry` operation stopped;
- the repair exceeds approved scope;
- the fix-forward budget is exhausted; or
- evidence is missing or contradictory.

The escalation may recommend a provider retry, rollback, containment, or a new
plan. It never performs a human-owned action.

## Error recovery

| Failure | Fix |
|---------|-----|
| `forge-provider.ts read` or `pipeline` returns no current pipeline for the exact revision | Treat it as waiting, subscribe or end the turn with the resume command, and escalate if the revision stays absent |
| Pipeline evidence is stale, malformed, or names another revision | Never count it as success. Re-read once from the forge; if it is still wrong, stop with `Revision absent` |
| No CI event subscription is available on the host | End the turn with `/delivery auto <KEY>` as the resume command |
| `forge-provider.ts retry` exits 1 (`stop`) | Record its reasons and continue with failure diagnosis; escalate test, unknown, and repeated infrastructure failures |
| The diagnosis return is malformed or oversized (`worker-result-bounds.ts check` exits non-zero) | Treat diagnosis as incomplete, never re-dispatch it, and escalate with the exact revision |
| `pipeline-route.ts` exits non-zero or its input is incomplete | Stop and escalate with the exact revision and evidence; never choose a route by hand |
| Fix-forward budget is exhausted or the repair exceeds the frozen run contract | Escalate with the failed checks and a superseding-plan request |

## Ledger writes

- Decision: phase, revision, pipeline status, URL, and attribution evidence.
- Waiting: exact revision and active subscription when present.
- Fix-forward: attempt number, failed revision, recovery branch, and new change
  reference.
- Stop: escalation reason and next human action.

## Terminal stops

| Stop | Message | Next |
|------|---------|------|
| Revision absent | The exact head or merged revision is unavailable | Repair provider evidence or escalate |
| Attribution unknown | The pipeline failure cannot be attributed safely | Human inspects the named checks and logs |
| Scope expansion | The repair exceeds the frozen run contract | Approve a superseding plan or abandon it |
| Budget exhausted | The bounded fix-forward budget is exhausted | Human chooses containment, rollback, or a new plan |
| CI retry required | The retry operation stopped: no retry policy, not infrastructure, or already retried once | Human retries in the forge, then resumes delivery |

## Papercut after one failed recovery

Apply the recovery in the failure table above once. If the same failure remains, file a papercut before any second blind retry of that action:

`bun "${FACTORY_ROOT}/scripts/papercut.ts" file <repoRoot> <run-id> --stage <stage> --script <script-or-skill> --tried <text> --expected <text> --actual <text> --fix <text> --severity <friction|bug|docs>`

The report lands under `<state-root>/runs/<run-id>/papercuts/`. Filing is local only: it creates no work item, merge request, or forge note, and a recovery that works on the first try needs no papercut. Then follow the table's escalation for pipeline monitoring; do not retry the same action again.

## Never

- Merge, close, approve, revert, force-push, or push to the default branch.
- Open a tracker or forge item from a papercut alone.
- Retry a failed provider job other than through the gated `retry` operation,
  more than once, or for a test failure or a deploy job.
- Reuse green or review evidence invalidated by a repair.
- Treat a successful open-change pipeline as proof that the merged revision
  passed on the default branch.
