# Workflow: mr-review-to-ready

Second-line review of a ready merge request: correctness pass, then approach pass,
optional publish, then optional factory comment-fix loop until the human is
ready to merge. Compose `/code-review-max` (or a host's native
`/code-review max`) and `/mr-review`. When fixing, compose
`/address-comments`. Do not reimplement their phases.

## Loop

Recurring: a ready MR needs the dual review chain and any resulting fixes before
a human merges.

## Trigger

**Event:** operator supplies a change **ref** (CLI alias: merge-request iid,
integer, e.g. `740`) in a runtime session with cwd = **target repo**.

Optional: work-item key for the same change, needed only if `/address-comments`
will run.

## Preconditions

- `scripts/forge-provider.ts` can `read` the change against the runtime manifest
- Change is open and fetchable:
  `bun "${FACTORY_ROOT}/scripts/forge-provider.ts" read "<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json" <read-input.json>`
  succeeds
- For the address-comments path: this delivery pack loaded, open MR on the spec branch,
  work-item key known
- `/mr-review` reads the stamped correctness findings either in this
  conversation or from a verified on-disk
  `.review/mr-<iid>/<full-head-sha>/max.md` whose trailing
  `<!-- code-review-max:mr=<iid> head=<full-head-sha> -->` marker matches the
  live iid and head SHA. It will not substitute its own correctness pass

## Steps

### 1. Correctness pass

Skip this step when a verified on-disk `.review/mr-<iid>/<full-head-sha>/max.md`
already matches the live iid and head SHA. Run it when that artifact is missing
or stale.

```
/code-review-max !<iid>
```

Or run a host's native `/code-review max !<iid>` when available. Example: `/code-review-max !740`.

Persist findings at `.review/mr-<iid>/<full-head-sha>/max.md`. Do not skip ahead
to `/mr-review` unless this exact iid and head has a validated max artifact.

If the command refuses (closed MR, ineligible, etc.), stop and report that.
Do not invent a replacement correctness review.

### 2. Approach pass

```
/mr-review <iid>
```

Follow the installed `mr-review` skill's SKILL.md exactly. Highlights this
workflow must not weaken:

- Stop if max-pass findings for this change and current head are missing from both
  the conversation and the pinned artifact
- Stop if `forge-provider.ts` `diff` is refused as incomplete or overflowed
- Derive approaches **before** reading the diff
- Write drafts under `.review/mr-<iid>/<full-head-sha>/` with `<!-- mr-review:<head-sha> -->`
- Dry-run each `forge-provider.ts` `note` (`dryRun: true`), print full note bodies, then **checkpoint** before publish

### 3. Checkpoint — publish review notes (push right)

`/mr-review` already offers: post everything, summary only, or nothing. That
**is** this checkpoint. Brief content is the printed note bodies + dry-run
result; do not add a second confirm layer.

On "nothing": workflow may still continue to human merge decision, or stop if
the operator only wanted a private review.

Verify: the chosen publish option is recorded in the ledger.

If notes for the same head SHA already exist on the MR, `/mr-review` posts
nothing — treat as success for the publish step and continue.

### 4. Decide fix path

After findings exist (posted or kept local), brief the operator:

- Verdict line from mr-review
- Count of `[bug]` / `[approach]` / `[nit]`, how many blocking
- When more than one safe next path remains, use `SKILL.md`'s **Human decision
  brief** to explain the trade-offs before asking.
- Choices: (a) run `/address-comments <WORK-ITEM-KEY>` when the MR was
  factory-built and comments are on the forge, (b) author fixes manually, (c) merge
  as-is, (d) abandon / escalate to humans

Verify: the operator's chosen path is recorded before continuing.

Do not merge. Do not resolve the forge threads.

### 5. Optional — address comments

If (a) and work-item key present:

```
/address-comments <WORK-ITEM-KEY>
```

Factory: classify, then action, dispute, answer, or skip, reply once per
thread, run the cumulative gates, and leave the MR draft under `[addressed !N]`
or escalate. It runs no review of its own; the next Stage 3 pass checks the
fixes, and `review-scope.ts` lets that pass read only what changed since the
last one when the change is small and stays inside reviewed files. Never merges. Never undrafts. A new head still needs the dual
Stage 3 pass before it may leave draft.

A later review of the same merge request does not re-investigate a rejection
while the code it cited is unchanged and the claim is the same. The review
lists what it dropped under `### Previously disproved`, so the operator can see
it, and deleting `.review/mr-<iid>/rejected.json` forgets every rejection. The
memory lives under the worktree-local `.review/`, so it is lost on a fresh
clone or another runtime, and it does not track fixed findings.

If the branch moves (new head SHA) and the operator wants another review pass,
restart from step 1 in this or a fresh conversation. Pinned artifacts make a
fresh conversation valid; a new SHA always requires a new max pass.

### 6. Done

Workflow is done when the operator states they are ready to merge (or abandon).
**Merge and `/openspec-archive` are human exits**, not steps this workflow runs:

1. Human merges the MR in the forge
2. Human runs `/openspec-archive <change-name>` in the target repo
3. Human closes the ticket if their team process requires it; post-merge
   verify moves it to the board's `done` column when the map names one

## Handoff

| Artifact | Consumer |
|----------|----------|
| `.review/mr-<iid>/<full-head-sha>/` | Pinned review brief and audit trail |
| Posted review notes | Authors / `/address-comments` |
| Operator "ready to merge" | Human merge + archive |

## Error recovery

| Failure | Fix |
|---------|-----|
| Empty / non-numeric iid | Ask for iid; stop |
| No current max-pass findings in this conversation or in a verified on-disk `.review/mr-<iid>/<full-head-sha>/max.md` for the live head | Tell operator to run `/code-review-max !<iid>` (or a host's native `/code-review max !<iid>` when available); stop |
| Only lightweight `/code-review` findings exist | Reject them: the lightweight command has no max fan-out or freshness stamp |
| Correctness marker names another iid or head SHA | Treat it as stale and restart at step 1 |
| `forge-provider.ts` `read`/`diff` failure or overflow | Report verbatim; stop |
| address-comments: no open MR / escalate | Stop with factory reason; no fake ready |
| Operator uses another review skill instead of a max pass | Invalid for this chain; `/mr-review` will refuse — redirect to step 1 |

## Papercut after one failed recovery

Apply the recovery in the failure table above once. If the same failure remains, file a papercut before any second blind retry of that action, as described in [`../reference/papercut.md`](../reference/papercut.md). Then follow the table's escalation for address-comments; do not retry the same action again.

## Out of scope

- Creating the MR (see [`ticket-to-mr`](ticket-to-mr.md))
- Auto-merge, auto-archive, tracker transitions
- Substituting a lightweight review for the max correctness pass or `/mr-review`

## Implementer notes

1. Enforce ordering: `/code-review-max` (or a host's native `/code-review max`) → `/mr-review`. `/mr-review` takes the max
   findings from this conversation or from the verified on-disk
   `.review/mr-<iid>/<full-head-sha>/max.md` matching the live iid and head SHA.
2. Do not batch `forge-provider.ts` `note` to skip permission prompts; mr-review requires per-note prompts. Never merge, close, or resolve threads.
3. Wire address-comments only when work-item key is known; otherwise stop after review with a brief that asks for the key or manual fix.
