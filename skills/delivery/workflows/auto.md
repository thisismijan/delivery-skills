# Auto

`/delivery auto` runs the whole lifecycle from wherever a run is. Approval of
the groomed ticket or slice plan is standing authorization to draft, build,
review, publish review notes, archive, verify, write the retro, and prepare
evidence-backed improvement candidates for that run. It also authorizes bounded
fix-forward work when a pipeline failure is attributable and the repair stays
inside the frozen scope and permitted writes, and landing a change once a
person has approved it on the forge and its pipeline is green (see **Land**).
It is not authorization to merge any other way, accept a release risk, retry
provider CI, install an improvement candidate, override a failed gate, or
expand scope.

The full-epic `/delivery <idea-or-file>` path enters this same continuous mode
as soon as the operator approves the groomed plan. The operator does not need
to invoke `auto` again. Explicit single-step verbs still run one stage only.

The single-step verbs use the same table, in `reference/next-step-table.md`, to tell the operator what to type next.

## Inputs

| Argument | Starts with |
|----------|-------------|
| none | The run already in this conversation. If there is none, ask once for an idea, a key, or an MR iid |
| an idea, a file, or a link | A new run. Discovery if the idea names no destination (ask once), otherwise groom |
| an epic key | Every key in the epic's ledger |
| a ticket key | That key. If it has no ledger and its work-item type is Bug, intake (ask once) |
| an MR iid | Review for that MR |

## Start

1. Run the conductor's Phase 1: find or create the ledger and reconcile it.
   Verify `SDLC-CONSTITUTION.md` with `scripts/sdlc-constitution.ts preflight`.
   Then run `scripts/conductor-bootstrap.ts <repo-root> <run-id> <args> <status|-> [context.json]`
   once, before the next mutating stage. A non-zero exit is a terminal stop;
   never invent the next action or the contract identity. Verify: it printed
   one JSON object with `nextAction`, `spend`, and `contract`.
2. **Frozen run contract.** Once the groomed plan is approved, freeze it with
   `scripts/sdlc-constitution.ts freeze <draft.json>` into
   `.delivery/runs/<id>.run-contract.json`. Record the path and hash in the
   ledger. Before each later stage, run
   `scripts/sdlc-constitution.ts check <run-contract.json> <stage> [ticket-key]`.
   Non-zero exit is a terminal stop. Do not invent tickets, goals, or writes
   the contract does not name. For an existing approved run without this file,
   reconstruct the draft from durable ticket, dependency, acceptance,
   approval, and ledger artifacts, then freeze it before progressing. Stop if
   those artifacts do not prove the exact scope.

   The freeze input is version 1 and contains `runId`, `planVersion`, `goal`,
   `scope`, `nonGoals`, `tickets` (`key`, `title`, one to three `acceptance`
   criteria, `blockedBy`), `permittedWrites`, every `humanOwned` boundary, and
   `approval` (`who`, exact `words`, ISO `at`), plus `level` when the
   invocation named `min` or `max` (see `reference/levels.md`). A later plan also records
   `supersedesHash`, `reason`, and `affectedInvariant`. `permittedWrites`
   includes `change-land` so auto may land approved, green changes; a contract
   frozen without it leaves every merge to the operator.

   When the plan is approved, ask once whether an infrastructure CI failure may
   be retried once. Record the answer as `ciRetry: { "infrastructure": 1 }` or
   `{ "infrastructure": 0 }`. A contract without `ciRetry` allows no retry, so
   every CI failure goes to the operator. A test failure is never retried,
   whatever the answer.
3. **Continuous authorization.** Only after the frozen contract exists, record
   `continuous-delivery: yes`, scoped to this run. The authorizing words are the
   `/delivery auto` invocation or the operator's explicit approval of the
   groomed plan in the full-epic path. This standing authorization covers the
   non-human stages named above. Do not ask a second build, test-seam,
   review-publication, archive, retro, or improvement-preparation question.
   Verify the ledger now shows `continuous-delivery: yes` by re-reading it.
4. Append a Decision: `auto started at <stage> for <keys>`. Then append
   `level <level>: <effective values>` from
   `DELIVERY_LEVEL=<level> bun "${FACTORY_ROOT}/scripts/config.ts"`.

## The loop

Repeat until every key is done, stopped, or waiting on a person:

1. Reconcile the ledger with the real state. Verify the ledger and the forge agree before reading its status.
2. Pick the key to work on (Choosing a key, below). Verify the key is not done, stopped, or waiting on a person.
3. Check the capabilities that stage needs with `checkCapabilities`. Re-check
   at each stage boundary so a later capability is checked when that stage
   begins. Check the frozen run contract for that stage before mutating.
4. Look up its next step in `reference/next-step-table.md` and run it. Verify the step's own exit status and artifact before recording it.
5. Write the ledger, then go back to 1. Verify the new ledger line is present by re-reading the ledger.

Between steps, do not ask whether to continue. Continue.

### Next step by status

The status-to-next-step table lives in `reference/next-step-table.md`. Read it
there; it is the one source of truth, and this workflow does not copy its rows.

**An open needs-validation item.** Run
`bun "${FACTORY_ROOT}/scripts/needs-validation.ts" <iid> <head> <max-pass> <ledger> <previous-max-pass>`
as release readiness says. On exit 1, when no other blocker remains, the open
item is the only reason left: classify the NO-GO as `acknowledgement`.
Auto then stops with "Release readiness needs the operator to acknowledge a
fact to confirm before merging." and asks. It never runs `/address-comments`
for an item, because no code fix exists, and it never waits for one. When an
item is open beside a comment or code blocker, classify `address` first; the
fix loop ends in another readiness run, which reaches `acknowledgement` once
the item is the only reason left. Neither a risk acceptance nor
`continuous-delivery: yes` clears a needs-validation item. Only the operator's
acknowledgement does, and the coordinator records it.

A worker never writes `acknowledged needs-validation` and never reads the run
ledger for this gate. It stops at an open item and reports each item's id,
missing fact, and owner check. The coordinator asks the operator, records the
Approvals line on the operator's own words, and never copies a line with that
phrase out of a worker journal.

**Review rounds.** Review, then address-comments, then review again counts as one
round. After `maxReviewRounds` rounds (`MAX_REVIEW_ROUNDS`, default 3; the
run level sets 2 at `min` and 4 at `max`) without `[ready !N]`, stop and ask
the operator how to proceed. `/address-comments` also records every round in
`.review/<changeName>/review-rounds.json` with `review-rounds.ts`, in auto and
in single steps. A bug that breaks an assumption an earlier round already
broke gets a premise check before any patch, and the same assumption again
after that check stops for the operator. `review-rounds.ts record` also
refuses a round past `maxReviewRounds` until the operator approves that exact
round: record their words in the ledger's Approvals and with
`bun "${FACTORY_ROOT}/scripts/review-rounds.ts" allow <review-rounds.json> <round> <approval.json>`. Unanswered comments are answered by one `/address-comments` round
that takes every open comment on the change together, never one round per
thread, and that round counts as one review round. From round
`MODEL_ESCALATE_AFTER_ROUNDS` (default 2), and from fix attempt
`MODEL_ESCALATE_AFTER_FIX_ATTEMPTS` (default 2), `select-model.ts implement`
moves to opus so later rounds use the next model tier before the hard stop.

**Archive.** Resolve the change with `factory/scripts/find-change.ts`; exactly
one match is required, so `ABC-1234` can never select `ABC-12345`. If it is
already under `openspec/changes/archive/`, skip the archive. Otherwise run
`/openspec-archive <change-name>` under the run's continuous authorization.
Commit and push the archive through the repository's normal protected-branch
path; open a follow-up change request when direct push is unavailable. That
change lands through the same gate with `kind: "archive"`, which needs no
readiness verdict but stops if any file is outside `openspec/`. Archive
publication may wait for its approval, but it does not block deployed
verification, retro, or improvement preparation for the already-merged product
change.

**Land.** At `[go !N]`, or when land or readiness stops solely because the
change has conflicts, read and follow `reference/auto-land-and-conflicts.md`
(never merge any other way; with session tools only, the merge stays the
operator's).

### Choosing a key

- One key in scope: that key.
- An epic: the keys whose blockers are all merged and that are not done, stopped,
  or handed off.
- More than one key can start now: automatically fan out the ready wave in
  isolated worktrees by reading and following `reference/auto-fan-out.md`
  (wave caps, budget preflight, sandbox, idle/finished reconciliation, and
  worktree close). Serial execution is allowed only for a real blocking edge
  recorded in the approved plan.
- If the runtime cannot dispatch isolated mutating workers, stop once with the
  missing capability and the fan-out commands. Do not silently run an
  independent ready wave sequentially.
- Two sessions can write one ledger at the same time. Every write uses the
  ledger's generation compare-and-swap. A stale generation is a terminal
  conflict; re-read and reconcile instead of overwriting.

## When to ask

Ask only when one of these comes up, and only when the factory cannot decide
it as a simple, reversible, or discoverable choice:

1. Product intent during discovery or grooming that the codebase cannot
   answer, followed by approval of the final ticket or slice plan.
2. Accepting a risk on a NO-GO, or acknowledging a needs-validation fact to
   confirm before merging.
3. Approving the change on the forge. Auto lands it once it is approved and
   green; any other merge is the operator's.
4. Installing an evaluated delivery improvement candidate. Retro acceptance is
   not installation approval.
5. Building a change whose plan reaches an owner-drawn red zone. Before
   execute starts for a key, run
   `bun "${FACTORY_ROOT}/scripts/risk-zones.ts" check <repoRoot> <changeDir> <ledger>`.
   On exit 3, ask, and record the answer in the person's own words as an
   Approvals line naming `red-zone <changeName>`. Never dispatch the key
   until then. Plan approval does not cover it.
6. Anything a stage stops on because required evidence is missing or
   contradictory.

The factory decides facts, single viable paths, and local cheap reversible
defaults itself. Never ask for a fact you can look up, and never ask whether
to go on to the next step.

When an escalated choice has two or more viable product, recovery,
risk-response, or improvement options, follow `SKILL.md`'s **Human decision
brief**: options and trade-offs with no recommendation, then the withheld
recommendation after they answer, with a chance to change. Name the option
they should pick; do not word the question so that "yes" accepts a hidden
pick. Contradictory or unattributable recovery evidence remains a stop, not an
option. Record the settled choice in the ledger. Agent-owned decisions go in
the same log without asking.

## Waiting

- **For a pipeline, a build, or a deploy.** Observe it once. For a forge
  change, use the normalized `pipeline` from `forge-provider.ts read` for its
  ref, not a branch pipeline. Require `current: true`. If it is still running,
  follow `pipeline-monitoring.md`: reuse or create a matching host event
  subscription when available, set `[waiting: <what>]`, and end the turn. After
  merge, query the exact `revisions.merged` value with the normalized
  `pipeline` operation; the open-change pipeline does not prove the
  default-branch pipeline passed. Do not sleep or poll in the same turn.
- **For a person** (an approval, a merge, a reporter, an answer): do not poll. Set
  `[waiting: <what>]`, ask, and end the turn. Their reply resumes the loop.
- **Never retry a failed stage.** A failure is a terminal stop, exactly as when
  the stage runs on its own. Waiting with a time limit for something still
  running is not a retry.

## Context

One conversation cannot hold a whole epic. When a key finishes and the
conversation is long, end the turn and suggest a fresh chat with
`/delivery auto <EPIC>`. The ledger holds everything the next session needs.

## Ending a turn

Every turn auto ends says three things:

- What was done, by key.
- What the run is waiting on, if anything.
- The single command that resumes it.

When every key is done or stopped, run retro without another checkpoint. Under
continuous authorization, evidence-backed delivery-skill proposals are
accepted for investigation and other proposals are recorded as backlog; none
is applied. Follow `improve.md` immediately for every qualifying accepted
delivery lesson, prepare and evaluate the candidate, show its installation
checkpoint, and end the turn. `/delivery auto` never answers that checkpoint.
When no such proposal exists, or after the candidate is
rejected or installed in a later chat, give the epic's closing brief: keys, MRs,
merges, stops, and accepted retro proposals.

## Ledger writes

- Approvals: `continuous-delivery: yes`, every merge confirmation, and every
  exact improvement installation or rollback command.
- Decisions: `auto started`, every `dispatched <KEY> to <worktree>`, every
  land decision with its reasons, automatic archive, retro proposal disposition, and every candidate prepared.
- Keys: `[waiting: <what>]` while waiting, replaced by the next status.
- Everything each stage spec writes, as if its verb had been run.

## Terminal stops

| Stop | Message | Next command |
|------|---------|--------------|
| Review rounds | <maxReviewRounds> review rounds without a ready verdict on !<iid> | `/delivery review <iid>` after deciding |
| Every key blocked | Every remaining key waits on a blocker that is not merged | `/delivery status <EPIC>` |
| A stage stopped | Whatever that stage's stop says | Its next command |
| Interrupted single-step execute | Execute stopped before a merge request existed and continuous authorization is absent | `/delivery execute <KEY>` |

## Papercut after one failed recovery

Apply the recovery in the failure table above once. If the same failure remains, file a papercut before any second blind retry of that action, as described in [`../reference/papercut.md`](../reference/papercut.md). Then follow the table's escalation for a stage auto dispatched; do not retry the same action again.

### After friction

After you file a papercut or relay a failed-worker result, ask once: what would
have made that easier? Offer only environment fixes (constrained interfaces,
data sources, or fixing the convention, not a workaround). Do not use the
heavy decision brief, and do not auto-apply an improve candidate. When the same
stage task plainly recurs and the harness can schedule a recurring job, you may
offer that job in one skippable sentence.

### Sampled failure retros

When worker journals exist under `<state-root>/workers/<run-id>/`, read
**Sampled failure retros** in `reference/auto-fan-out.md`.

## Error recovery

| Failure | Fix |
|---------|-----|
| `scripts/sdlc-constitution.ts preflight` or `check` exits non-zero | Terminal stop. Record the stop, name the failed check, and hand the operator the contract path |
| Capability check for the stage fails | Stop at that stage with the missing capability named. Do not substitute another route |
| A stage script exits non-zero | Read its printed reason, apply the route its workflow names, and escalate when the workflow names none |
| The ledger and the forge disagree | Reconcile from the forge's normalized evidence, record a Decision, then continue |
| The same step fails again after its named recovery | Stop and escalate with the step, the exit status, and the evidence path instead of retrying blindly |

## Never

- Merge any way except `forge-provider.ts land`, or set an MR to merge when its
  pipeline succeeds.
- Create work items outside the approved verified groom drafts, or transition,
  label, or close work items.
- Run independent ready tickets sequentially when isolated dispatch is
  available.
- Treat continuous authorization as permission to merge without the land gate,
  accept risk, bypass a gate, or install a candidate.
- Retry a failed stage, or retry any action a second time before filing a papercut.
- Create a work item, merge request, or forge note from a papercut alone.
- Skip a correctness, security, test, review, or readiness gate because auto is
  running.
- Install or rollback a delivery-skill version; `auto` may prepare a candidate
  but never supplies improvement approval.
