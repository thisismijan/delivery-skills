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
  `bun "${FACTORY_ROOT}/scripts/forge-provider.ts" read <read-input.json>`
  succeeds
- For the address-comments path: this delivery pack loaded, open MR on the spec branch,
  work-item key known
- `/mr-review` reads the stamped correctness findings either in this
  conversation or from a verified on-disk
  `.review/mr-<iid>/<full-head-sha>/max.md` whose trailing
  `<!-- code-review-max:mr=<iid> head=<full-head-sha> -->` marker matches the
  live iid and head SHA. It will not substitute its own correctness pass

## Steps

### 0. Wait for MR comments (initial pass)

On the first pass after `/execute` opens a non-draft MR (skip after
`/address-comments` or single-step `/delivery review`), run
`scripts/mr-comment-wait.ts` (`MR_COMMENT_WAIT_MINUTES`, default 30): exit `0`
proceeds, exit `3` sets `[waiting: <what>]` and ends the turn, exit `1` stops.

### 1. Correctness pass

Skip this step when a verified on-disk `.review/mr-<iid>/<full-head-sha>/max.md`
already matches the live iid and head SHA. Run it when that artifact is missing
or stale.

```
/code-review-max !<iid>
```

Or run a host's native `/code-review max !<iid>` when available (e.g. `/code-review-max !740`). Persist to `.review/mr-<iid>/<full-head-sha>/max.md`. Never skip to `/mr-review` without a validated max artifact; on refusal, stop without inventing a replacement.

### 2. Approach pass

```
/mr-review <iid>
```

Follow `mr-review` SKILL.md exactly:
- Stop if max-pass findings for this change and head are missing from both this conversation and `.review/mr-<iid>/<full-head-sha>/max.md`
- Stop if `forge-provider.ts` `diff` is refused as incomplete or overflowed
- Derive approaches **before** reading the diff
- Write drafts under `.review/mr-<iid>/<full-head-sha>/` with `<!-- mr-review:<head-sha> -->`
- Dry-run each `forge-provider.ts` `note` (`dryRun: true`), print full note bodies, then **checkpoint** before publish

### 3. Checkpoint — publish review notes (push right)

`/mr-review` offers: post everything, summary only, or nothing — that **is** this checkpoint (no second confirm layer). On "nothing", continue to human merge decision or stop. Verify: chosen publish option is recorded in the ledger. Existing notes for the same head SHA count as published.

### 4. Decide fix path

After findings exist, check unanswered MR comments and brief the operator:
- Verdict line from mr-review; counts of `[bug]` / `[approach]` / `[nit]`, blockers, and unanswered MR comments
- Use `SKILL.md`'s **Human decision brief** before asking when multiple safe paths remain
- Choices: (a) `/address-comments <WORK-ITEM-KEY>` (factory-built MR), (b) manual fix, (c) merge as-is, (d) abandon / escalate

Verify: the operator's chosen path is recorded. Do not merge or resolve forge threads.

### 5. Optional — address comments

If (a) and work-item key present:

```
/address-comments <WORK-ITEM-KEY>
```

Factory: classify every open MR comment (external comments and `/mr-review`
findings) in one batch, reply once per thread, run cumulative gates, and leave
MR draft under `[addressed !N]` or escalate. It runs no review of its own; Stage 3
then runs one delta `/code-review-max` + `/mr-review` pass (`review-scope.ts`)
before undrafting. Never merges or undrafts; a new head needs that delta pass.

Later reviews of the same MR skip re-investigating a rejection while its cited
code is unchanged and the claim is the same, listing dropped items under
`### Previously disproved` (delete `.review/mr-<iid>/rejected.json` to forget;
worktree-local `.review/` only, lost on a fresh clone or another runtime, never
tracks fixed findings).

If the branch moves (new head SHA), restart from step 1 in this or a fresh
conversation; a new SHA always requires a new max pass.

### 6. Done

Done when the operator states they are ready to merge (or abandon). **Merge and
`/openspec-archive` are human exits**: (1) human merges in the forge, (2) human
runs `/openspec-archive <change-name>`, (3) post-merge verify moves the ticket
to `done` when mapped.

## Handoff

| Artifact | Consumer |
|----------|----------|
| `.review/mr-<iid>/<full-head-sha>/` | Pinned audit trail |
| Posted review notes | Authors / `/address-comments` |
| Operator "ready to merge" | Human merge + archive |

## Error recovery

| Failure | Fix |
|---------|-----|
| Empty / non-numeric iid | Ask for iid; stop |
| No current max-pass findings in conversation or verified `.review/mr-<iid>/<full-head-sha>/max.md` for live head | Run `/code-review-max !<iid>` (or native `/code-review max !<iid>`); stop |
| Only lightweight `/code-review` findings exist | Reject them: the lightweight command has no max fan-out or freshness stamp |
| Marker names another iid or head SHA | Stale; restart at step 1 |
| `forge-provider.ts` `read`/`diff` failure or overflow | Report verbatim; stop |
| address-comments: no open MR / escalate | Stop with factory reason; no fake ready |
| Another review skill used instead of max pass | Invalid; redirect to step 1 |

## Papercut after one failed recovery

Apply the recovery above once. If the same failure remains, file a papercut before any second blind retry per [`../reference/papercut.md`](../reference/papercut.md), then follow the table's escalation for address-comments.

## Out of scope

- Creating the MR ([`ticket-to-mr`](ticket-to-mr.md)); auto-merge, auto-archive, tracker transitions; substituting a lightweight review

## Implementer notes

1. Enforce `/code-review-max` (or native `/code-review max`) → `/mr-review`, taking findings from this conversation or verified `.review/mr-<iid>/<full-head-sha>/max.md`.
2. Never batch `forge-provider.ts` `note` to skip per-note prompts; never merge, close, or resolve threads.
3. Wire address-comments only when work-item key is known; else stop and ask for the key or manual fix.
