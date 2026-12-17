# Auto

`/delivery auto` runs the full lifecycle from wherever a run sits. Plan approval
is standing authorization to draft, build, review, publish notes, archive,
verify, write retro, prepare evidence-backed improvement candidates, run bounded
fix-forward inside frozen scope, and land approved green changes (**Land**). It
is not authorization to merge any other way, accept a release risk, retry
provider CI without contract approval, install an improvement candidate,
override a failed gate, or expand scope. `SDLC-CONSTITUTION.md` wins on every
conflict.

Full-epic `/delivery <idea-or-file>` enters continuous mode automatically once
the groomed plan is approved. Explicit single-step verbs run one stage only and
share `reference/next-step-table.md`.

## Inputs

| Argument | Starts with |
|----------|-------------|
| none | Current conversation's run (or ask once for idea, key, or MR iid) |
| idea, file, or link | New run: discovery if destination unclear (ask once), else groom |
| epic key | Every key in the epic's ledger |
| ticket key | That key (Bug with no ledger: intake, ask once) |
| MR iid | Review for that MR |

## Start

1. Run conductor Phase 1: reconcile the ledger and run the atomic stage gate
   once before the next mutating stage:
   `delivery step auto --repo <repo-root> --run-id <run-id> --args "<args>" --status <status|->`
   (fallback: `bun "${FACTORY_ROOT}/scripts/step-gate.ts" auto ...`). Exit `3`
   pauses at `[paused: budget]`; non-zero exit `1` is a terminal stop. Verify:
   printed JSON has `ok: true`, `nextAction`, `spend`, `contract`, and `models`.
2. **Frozen run contract.** Once the groomed plan is approved, freeze it with
   `scripts/sdlc-constitution.ts freeze <draft.json>` to
   `.delivery/runs/<id>.run-contract.json` and record its path and hash in the
   ledger (read `reference/auto-stage-rules.md` for version-1 fields and
   `ciRetry`). Before each later stage, `delivery step <stage>` enforces
   `scripts/sdlc-constitution.ts check <run-contract.json> <stage> [ticket-key]`;
   non-zero exit is a terminal stop. Verify: contract hash is recorded in the
   ledger.
3. **Continuous authorization.** Only after the frozen contract exists, record
   `continuous-delivery: yes` scoped to this run from `/delivery auto` or plan
   approval. Do not ask a second build, test-seam, review-publication, archive,
   retro, or improvement-preparation question. Verify: re-read the ledger to
   confirm `continuous-delivery: yes`.
4. Append Decisions `auto started at <stage> for <keys>` and
   `level <level>: <effective values>` from `delivery step` / `config.ts`.
   Verify: both lines appear in the ledger.

## The loop

Repeat until every key is done, stopped, or waiting on a person:

1. Reconcile the ledger with real state. Verify: ledger and forge agree before reading status.
2. Pick the key(s) to work on (**Choosing a key**). Verify: chosen key is not done, stopped, or waiting.
3. Re-check `checkCapabilities` at each stage boundary and run `delivery step <stage>` (fallback `scripts/step-gate.ts`) before mutating. Verify: exit `0` (exit `3` pauses at `[paused: budget]`; exit `1` stops).
4. Look up the next step in `reference/next-step-table.md` and run it. Verify: step exit status and artifact before recording.
5. Write the ledger and loop to 1 without asking to continue. Verify: new ledger line is present on re-read.

### Next step by status

The single source of truth is `reference/next-step-table.md`; do not copy rows here.

- **Open needs-validation item:** run
  `bun "${FACTORY_ROOT}/scripts/needs-validation.ts" <iid> <head> <max-pass> <ledger> <previous-max-pass>`.
  On exit 1 with no other blocker left, classify NO-GO as `acknowledgement`,
  stop with "Release readiness needs the operator to acknowledge a fact to
  confirm before merging." and ask. Never run `/address-comments` for it or wait
  for a code fix. Neither a risk acceptance nor `continuous-delivery: yes`
  clears it. A worker never writes `acknowledged needs-validation` and never
  reads the run ledger for this gate; the coordinator records the operator's
  words and never copies that phrase from a worker journal (see
  `reference/auto-stage-rules.md`).
- **Review rounds:** after `maxReviewRounds` without `[ready !N]`, stop and ask.
  Unanswered comments are answered in one `/address-comments` round, never one round per thread, and that round counts as one review round. For round limits,
  `review-rounds.ts allow`, premise checks, and model escalation, read
  `reference/auto-stage-rules.md`.
- **Archive:** resolve with `factory/scripts/find-change.ts` and run
  `/openspec-archive <change-name>` under continuous authorization (skip if
  already archived); read `reference/auto-stage-rules.md` for protected-branch
  archive publication (`kind: "archive"`, stops if any file is outside
  `openspec/`).
- **Land:** at `[go !N]` or conflict-only stops, read and follow
  `reference/auto-land-and-conflicts.md` (never merge any other way; session-tool
  only hosts leave merge to the operator).

### Choosing a key

- Single key in scope: run it. Epic: run keys whose blockers are all merged and
  not done, stopped, or handed off.
- Multiple ready keys: fan out the wave in isolated worktrees by reading and
  following `reference/auto-fan-out.md` (serial execution only for recorded
  blocking edges). If isolated dispatch is unavailable, stop once with worktree
  commands. Do not silently run an independent ready wave sequentially.
- Every ledger write uses generation compare-and-swap; stale generation is a
  terminal conflict.

## When to ask

Ask only when one of these comes up and the factory cannot decide locally:

1. Product intent during discovery/grooming the codebase cannot answer, and
   approval of the final ticket/slice plan.
2. Risk acceptance on NO-GO, or acknowledging a needs-validation fact to confirm
   before merging.
3. Approving the change on the forge (auto lands approved green changes; other
   merges are the operator's).
4. Installing an evaluated delivery improvement candidate (retro acceptance is not
   installation approval).
5. Red-zone changes: before execute, run
   `bun "${FACTORY_ROOT}/scripts/risk-zones.ts" check <repoRoot> <changeDir> <ledger>`.
   On exit 3, ask and record an Approvals line naming `red-zone <changeName>`
   before dispatching.
6. Missing or contradictory evidence a stage stops on.

For escalated choices with two or more viable options, follow `SKILL.md`'s
**Human decision brief**: options and trade-offs first, withheld recommendation
after they pick. Name every option they can pick; never phrase "yes" to accept a
hidden pick. Contradictory or unattributable recovery evidence remains a stop,
not an option. Agent-owned decisions go in the same log without asking.

## Waiting

- **For a pipeline, a build, or a deploy:** observe once using
  normalized `pipeline` from `forge-provider.ts read` (`current: true`), not a branch pipeline.
  If running, follow `pipeline-monitoring.md` (event subscription when
  available), set `[waiting: <what>]`, and end the turn. After merge, query the
  exact `revisions.merged` value with the normalized `pipeline` operation.
  Do not sleep or poll in the same turn.
- **For a person** (approval, merge, reporter, answer): do not poll. Set
  `[waiting: <what>]`, ask, and end the turn.
- **Never retry a failed stage.** Waiting with a time limit is not a retry.

## Context

When a key finishes and context is long, end the turn and suggest a fresh chat
with `/delivery auto <EPIC>`.

## Ending a turn

State: (1) what was done by key, (2) what the run waits on, (3) the single
resume command.

When every key is done or stopped, run retro without another checkpoint. Accept
evidence-backed delivery-skill proposals for investigation (others to backlog),
immediately follow `improve.md` to prepare/evaluate candidates, show the
installation checkpoint, and end the turn. `/delivery auto` never answers
that checkpoint. Otherwise present the closing brief.

## Ledger writes

- Approvals: `continuous-delivery: yes`, merge confirmations, exact improvement
  apply/rollback commands.
- Decisions: `auto started`, `dispatched <KEY> to <worktree>`, land decisions,
  automatic archive, retro dispositions, prepared candidates.
- Keys: `[waiting: <what>]` while waiting, plus every stage's normal writes.

## Terminal stops

| Stop | Message | Next command |
|------|---------|--------------|
| Review rounds | <maxReviewRounds> review rounds without a ready verdict on !<iid> | `/delivery review <iid>` after deciding |
| Every key blocked | Every remaining key waits on a blocker that is not merged | `/delivery status <EPIC>` |
| A stage stopped | Whatever that stage's stop says | Its next command |
| Interrupted single-step execute | Execute stopped before a merge request existed and continuous authorization is absent | `/delivery execute <KEY>` |

## Papercut after one failed recovery

Apply the named recovery once. If the same failure recurs, file a papercut
before any second blind retry per [`../reference/papercut.md`](../reference/papercut.md),
then follow the table's escalation for a stage auto dispatched.

### After friction

After filing a papercut or relaying a failed worker, ask once: what would have
made that easier? Offer only environment fixes (interfaces, data sources,
conventions). Do not use the heavy decision brief, and do not auto-apply an
improve candidate. If a stage task plainly recurs and the harness supports
scheduling, offer it in one skippable sentence.

### Sampled failure retros

When worker journals exist under `<state-root>/workers/<run-id>/`, read
**Sampled failure retros** in `reference/auto-fan-out.md`.

## Error recovery

| Failure | Fix |
|---------|-----|
| `delivery step` / `scripts/step-gate.ts` exits `1` | Terminal stop. Record the stop, name every failed check in `failures`, and hand the operator the contract path |
| `delivery step` / `scripts/step-gate.ts` exits `3` | Pause at `[paused: budget]` and follow `reference/budget-gate.md` |
| Capability check for the stage fails | Stop at that stage naming the missing capability; never substitute another route |
| A stage script exits non-zero | Read its printed reason, apply its workflow route, or escalate when none applies |
| Ledger and forge disagree | Reconcile from normalized forge evidence, record a Decision, then continue |
| Same step fails after named recovery | Stop and escalate with step, exit code, and evidence path instead of retrying blindly |

## Never

- Merge any way except `forge-provider.ts land`, or enable auto-merge on green.
- Create work items outside approved groom drafts, or transition/label/close items.
- Run independent ready tickets sequentially when isolated dispatch is available.
- Treat continuous authorization as permission to merge without the land gate,
  accept risk, bypass a gate, or install/rollback a candidate.
- Retry a failed stage or retry twice without filing a papercut.
- Create a work item, merge request, or forge note from a papercut alone.
- Skip a correctness, security, test, review, or readiness gate.
- Install or rollback a delivery-skill version; `auto` may prepare a candidate
  but never supplies improvement approval.
