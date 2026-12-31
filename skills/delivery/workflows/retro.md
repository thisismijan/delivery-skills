# Retro

Stage 6 of the delivery conductor. It reviews a ticket or epic and proposes
changes to the **environment** (groom, draft, gates, reviewers, conductor, repo
checks), not the shipped product code.

It also writes an educational postmortem reconstructing attempts, failures,
pivots, and final design to extract DSA and system-design lessons, not an
incident report or changelog.

It proposes only and applies nothing. Accepted proposals outside the delivery
skill become later tickets or MRs; those targeting it feed approval-gated
`/delivery improve`.

## Inputs

- A work-item key. A ticket key scopes the retro to that ticket. An epic key
  scopes it to every key in the epic's ledger.

## Preconditions

1. **Ledger.** Find it (`delivery-ledger.md`). If `.delivery/runs/` has no
   ledgers, follow **Cold-start mining** below. Otherwise no ledger for `<KEY>`
   stops: "no delivery record for <KEY>; a retro needs one".
2. **Something finished.** At least one key in scope is `[merged !N]`,
   `[verified !N]`, `[regressed !N]`, or `[stopped: <reason>]`. Otherwise stop:
   "nothing in <KEY> has finished yet".

## Cold-start mining

When `.delivery/runs/` has no prior ledgers, run read-only
`bun "${FACTORY_ROOT}/scripts/retro-mine.ts" mine <repoRoot> [--limit 50]`
against the forge provider. Present each recurring review-comment or revert
class (at least two merged changes) with source links and its highest fix level
(`test`, `lint-rule`, or one-line `REVIEW.md` rule) as proposals only; edit no
files and create no work items. On forge error, fail closed without inventing
findings; on empty merged history, report zero classes cleanly.

## Primary sources

Read primary records, not summaries. For each key in scope, read what exists
and record unreadable sources as gaps:

- The ledger: decisions, stops, approvals, and voided verdicts.
- Grooming `decisions.md` files under `.delivery/grooming/`: the operator's
  pick, the withheld recommendation, and whether they differed.
- The factory's record of the run: stage results, gate failures, holdout
  verdicts, escalations, reruns, and continues.
- Session dispatch logs under `.delivery/runs/<run-id>/sessions/` (plus any
  routing observations and review lens model records), read via
  `scripts/sessions.ts`.
- The MR: review threads, which findings were acted on and which were dismissed,
  address-comments rounds, and commits pushed after the first review.
- The readiness brief and the post-merge verify result.
- The work item's comments.
- Transcripts of the delivery sessions, if the operator points to them.
- Earlier retros: the Lessons section of every ledger in the ledger directory
  (`delivery-ledger.md`).

## Steps

### 1. Build the timeline

For each key: when each stage started and ended, how many factory runs, how
many review rounds, which verdicts were voided, and every terminal stop.

### 2. Reconstruct the engineering story

Follow the evidence through commits, diffs, gate results, review findings, and
operator decisions. Reconstruct the sequence, not only the final code:

1. **The problem.** State the concrete input, required output, constraints, and
   why the obvious solution was not enough.
2. **The first model.** Explain the initial representation and approach. Name
   its assumptions before judging it.
3. **The failure.** Give the smallest counterexample, test, production signal,
   or review finding that disproved an assumption. Distinguish observed evidence
   from inference.
4. **The evolution.** For every material pivot, use the chain:
   `attempt → evidence of failure → changed model → result`.
5. **The final design.** Explain the representation, invariants, boundaries,
   and why this design survived cases that defeated the earlier attempts.

Do not invent abandoned approaches when history is thin; label the gap.
Cite code or tests rather than private transcript reasoning.

### 3. Analyse DSA and system design

Write a compact case study on choosing a model, not a terminology catalogue.

#### Data structures and algorithms

- Name the data representation and the operations that dominate.
- State the invariant each important structure maintains.
- Explain why it fits better than the nearest plausible alternative.
- Give time and space complexity for the important path, with relevant
  bounds such as files, rows, graph nodes, or requests.
- Identify adversarial and boundary cases and the test that covers each.
- If no meaningful algorithm or data-structure choice exists, write
  `No material DSA decision in this change` and explain why. Never retrofit a
  textbook algorithm onto plain application plumbing.

#### System design

- Draw the request, event, or data flow across components and trust boundaries.
- Explain ownership of state, consistency model, concurrency control,
  idempotency, failure handling, retries, timeouts, and recovery.
- Describe compatibility and rollout concerns: old/new versions, contracts,
  migrations, observability, and rollback.
- Name the trade-off concretely: what became cheaper and
  what became more expensive.
- Separate current measured limits from hypothetical scale concerns.

### 4. Write the learning postmortem

Write `.delivery/runs/<run-id>-postmortem.md` and link it from the ledger's
Decisions section. Use this structure:

```markdown
# Engineering postmortem: <problem>

## Problem and constraints
## Attempt 1: <model>
### Why it looked reasonable
### Counterexample or failure
## Design evolution
### Attempt 2: <changed model>
### What the evidence changed
## Final design
### Representation and invariants
### Component and data flow
## DSA analysis
### Operations and complexity
### Boundary and adversarial cases
## System-design analysis
### State, consistency, and concurrency
### Failure handling and recovery
### Compatibility, rollout, and observability
## Alternatives not taken
## Reusable lessons
## Exercises for the reader
```

Add numbered attempts supported by evidence. Every claim
about an attempt or failure links to a commit, diff, test, gate artifact, review
thread, or decision. End with 2 to 5 questions varying a constraint,
counterexample, or alternative.

### 5. Find the corrections

A **correction** is any fix to the work after a stage handed it on. Examples:

- A factory gate failed: green gate regression, honesty gate, coverage gate,
  holdout.
- A review finding was acted on.
- The operator corrected a stage's output.
- A readiness NO-GO.
- A post-merge regression.

For each correction, record what happened, which stage *should* have caught
it, and which *did*.

### 6. Group corrections into mistake classes

Group corrections by root cause, named by mistake, not symptom ("draft omits
migration down path", not "migration review comment").

A class **qualifies** at 2+ occurrences across this scope and prior Lessons (or
1 if it reached production); otherwise record as `candidate`.

### 7. Choose the fix level

For each qualifying class, choose the highest level that would have stopped it:

1. **Pipeline structure.** Stage order, a new stage, a new factory gate.
2. **Schema or types.** For example the skill registry schema or the result
   contract, so the mistake cannot be expressed.
3. **Deterministic check.** A lint rule, hook, CI guard, or factory hook. Its
   error message names the fix.
4. **Test.**
5. **Review standard.** A rule for the holdout reviewer or `/mr-review`. Use
   this only for judgement calls no check could make, such as consistency
   across files.
6. **Docs or steering text.** Last, and only when nothing above applies.

Record each class's rule-to-enforcement mapping
(`type | test | lint | gate | prose`), preferring deterministic enforcement
over `prose` whenever feasible. Format: `reference/rule-to-enforcement.md`.

Also propose removing steering text, rules, or gates that never fired in this
scope or earlier retros.

### 8. Prove each proposal

Each proposal must catch a real past case:

- Linked correction it would have caught.
- Proof: the check fails on that commit/diff, or the rule flags that finding.
- Target: stage skill, factory gate, review standard, conductor, or target repo.
- Cost: runtime, false-positive risk, maintenance.

If the target repo tests its contributor rules, note it and keep that test green.

### 9. Track dismissed findings

Record each dismissed review finding's pattern with a confidence:

- `candidate`: dismissed once.
- `recurring`: dismissed twice.
- `strong`: dismissed three times or more.

A `strong` pattern becomes a proposal, with the dismissals as evidence: tell
the reviewer not to raise it, and for an automated reviewer add a bounded rule
from `scripts/triage-memory.ts propose` (see
`address-comments/reference/triage-memory.md`). Never edit the rubric itself.

### 10. Measure look-away

Run `bun "${FACTORY_ROOT}/scripts/look-away-metrics.ts" <state-root> <run-id>`.
Take the state root and the run id from the ledger found in Preconditions: the
state root is the ledger's folder, and the run id is its file name without
`.md`. Read the report it prints and present it in plain words, with no field
names:

- The most tickets executing at once. When the worker records are missing or
  unusable, say the peak is unknown and why. When a worker has no finish time,
  say the peak is at least that number.
- The operator stops by stage, with the total. Name any unreadable lines in
  full and any unreadable journals by file name, and say the counts are
  incomplete when a journal could not be read.
- Any worker the coordinator stopped for being idle. That is not an operator
  stop.
- The longest stretch without an operator interrupt, in hours and minutes, or
  unknown with the reason. Say the stretch includes time spent waiting for a
  person, so a long one can be waiting and not unsupervised work.
- The suggestion, raise or hold, with the reason, the limit the run used, and
  the limit configured now. It suggests raise only when the peak has
  reached the limit the run used, the stretch is known and at least four hours,
  and nothing else argues against it. Otherwise it suggests hold.

The figures cover the whole run; a single-ticket retro shows them and says so.

The suggestion is advice. Retro changes no setting, creates no work item for
it, and adds no checkpoint, in single-step or continuous mode.

When the script fails, report the figures as not measured, with its message.
Estimate nothing and carry on.

### 11. Review token cost

Run `bun "${FACTORY_ROOT}/scripts/cost-review.ts" <repoRoot> <ledger.md>` with
the ledger found in Preconditions. It reads, for every key in the ledger:

- measured token counts and cost, when the run recorded them;
- the cost drivers every run leaves behind: review rounds, review lens runs,
  focused passes, green gate attempts, the largest subagent packet, and
  workers a script made unnecessary.

When the host can export the run's session transcripts, also run
`bun "${FACTORY_ROOT}/scripts/transcript-cost.ts" <transcript.json>...` on
them. It reports
where each session's tool output went: file reads, searches, command and test
output, re-reads, reads of a factory script's source, and host tool listings. It counts characters of tool output, not billed
tokens. When no transcript can be exported, say so and skip it.

Add `--required-file <path>` per skill or reference file the run had to open,
and `--arm <name> --forbidden-root <path>` per evaluation arm. It lists
unopened files and cross-arm reads (exit 1). See `reference/eval-hygiene.md`.

Also run `bun "${FACTORY_ROOT}/scripts/cost-review.ts" trends <repoRoot>`. It is
read-only. It lists the run ledgers under the state root's `runs/` folder,
oldest first by Created date, with each run's keys, review rounds, green
gate repairs, papercuts, and measured tokens and cost per ticket, and the trend
of each across runs.

Present it in plain words, with no field names:

- **Where the tokens went.** When measured figures exist, give the totals and
  the kinds of work that used the most, largest first, with each one's share.
  When none exist, say the run was not measured and that the drivers below are
  proxies, not token counts. Never estimate a token figure.
- **Papercuts.** Say how many papercuts the run's keys filed and name the
  scripts or skills with the most, with their severities, as the script
  prints them. Report them as friction evidence only, never as a token figure
  or a saving. When none were filed, say "No papercuts were filed." and
  nothing more. When the script says they could not be read, say that and
  which file, count none, and present the rest of the cost review as usual.
- **What drove the cost.** The tickets with the most review rounds, repairs,
  or the largest packets, and the work scripts avoided.
- **Savings to consider.** Each finding the script prints, with its evidence.
- **Cross-run trends.** Show the runs oldest first, then say whether review
  rounds, green gate repairs, papercuts, and measured cost per ticket are
  drifting up, down, or flat, as the script prints them, next to the single-run
  token cost. Say a run that recorded no token counts was not measured, and
  show no token or cost figure for it. With fewer
  than two comparable runs, say a trend needs at least two runs. When the
  script lists ledger files it could not read, name each unreadable ledger file
  with its reason and count nothing from it. A trend is evidence only: it is
  never a work item, a candidate, or a saving by itself, and a drift becomes a
  proposal only through steps 7 and 8.

A saving becomes a proposal like any other: it needs a class, the evidence,
the fix level, and a proof from steps 7 and 8. It may make a step cheaper; it
may never remove or weaken a gate, a review, a holdout, or a quality check, and
a cheaper model needs a paired benchmark first. When a script fails, report that
part as not reviewed, with its message, and carry on.

### 11a. Sync SOPs and specs

Decisions made during grooming, review, and release readiness can stay in
operator notes while the repository's written procedures drift. Inspect two
sources for every key in scope:

- the `.delivery/grooming/*/decisions.md` files in scope: settled edge-case
  rulings, not the pick-versus-recommendation record already read for the
  timeline;
- the `acknowledged needs-validation` lines in the ledger's `## Approvals`
  section: external facts an operator accepted as true.

A **candidate** is a durable edge-case ruling or operational fact that the
repository's documentation does not yet reflect. Check `openspec/specs/`, the
ADRs, the runbooks, and any present `.agents/skills/{design-principles,project-goals}/SKILL.md`
before listing one, and skip any that are already recorded. A ruling that
applied to one ticket only is not durable. Also check whether a recurring
mistake class or repeated human correction warrants a 1-line patch proposal to
`.agents/skills/design-principles/SKILL.md` (invariants, anti-patterns, or
30-day pruning) or `.agents/skills/project-goals/SKILL.md` (subsystem scorecard
or zero-regression bar).

List each candidate with:

- its source link: the `decisions.md` entry or the ledger Approvals line;
- the ruling or fact, in one sentence;
- the suggested durable target: `openspec/specs/`, an ADR, a runbook, or `.agents/skills/{design-principles,project-goals}/SKILL.md`.

When no candidates exist, report that no SOP or spec sync candidates were found;
do not invent one. A source that cannot be read is recorded
as a gap.

Retro emits proposal or ticket text only. It never edits repository docs, ADRs,
runbooks, or `openspec/specs/`, and creates no work item for a candidate. Each
accepted candidate becomes its own ticket or MR through the normal process, in a
later session.

### 11b. Evaluate session models by stage

Run `bun "${FACTORY_ROOT}/scripts/sessions.ts" evaluate <repoRoot> <run-id-or-key>`
using the run id from the ledger for an epic retro, or the ticket key for a
single-ticket retro. It is read-only. It inspects the session dispatch records,
routing observations, review lens model records, and stage rework artifacts for
the scope and evaluates how each model performed for the SDLC stage it served.

Present it in plain words, with no field names:

- **Models used per stage.** For every SDLC stage with recorded dispatches,
  list the subagents spawned, the models and capability tiers used, dispatch
  counts and statuses, measured tokens and share of run tokens, cost, and wall
  time. Say any unmeasured stage or dispatch was not measured, and never
  estimate a token figure. When no session dispatches were recorded for the
  scope, say so plainly and skip the evaluation without inventing figures.
- **Stage fit evaluation.** Review each finding the script prints alongside the
  corrections from step 5:
  - **Capability floor breaches.** Flag any role with a required capability
    floor (such as holdout review, approach challenge, first-pass review, or
    parallel review lenses) that ran below its required tier.
  - **Rework versus model tier.** Separate stages where a lower-tier model hit
    failures, escalations, or repeated rework (candidate for justified
    escalation) from stages where a frontier model still hit rework (signals a
    spec, test seam, packet, or check problem rather than the model).
  - **Over-provisioning candidates.** Note standard-default roles that ran
    cleanly on frontier outside a max-level run, or clean dispatches with a
    cheaper shadow recommendation and no safety floor. A cheaper model is a
    candidate only: it needs a paired benchmark first and may never lower a
    safety floor or weaken a gate, review, or holdout.
  - **Review diversity and spend concentration.** Note review runs where every
    seat used a single model family, and any stage and model pair that used half
    or more of the run's measured tokens.
  - **Model-tier upgrades and prompt hygiene.** Check
    `.delivery/routing/model-inventory.json` for default model-tier upgrades
    since prior runs. When a tier upgrades, run
    `bun "${FACTORY_ROOT}/scripts/skill-quality.ts" hygiene <repoRoot>`
    read-only and recommend evaluating prose reductions through
    `/delivery improve`'s ablation arm without weakening safety floors.

Any model or routing change becomes a proposal through steps 7 and 8 like any
other. Retro never edits model catalogues, model overrides, or routing policy in
this session. When the script fails, report the session model evaluation as not
reviewed, with its message, and carry on.

### 12. Present

Show the look-away figures from step 10 and the token cost from step 11 first,
then the SOP and spec sync candidates from step 11a, or the statement that none
were found, then the stage-by-stage session and model evaluation from step 11b,
then list proposals most severe first: production regressions first, then by how
many corrections each would have prevented. For each, give the class, its
occurrences, the fix level, the proof, the target, and the cost.

For a single-step retro, ask the operator to accept, reject, or backlog each
one. When the ledger records `continuous-delivery: yes`, do not add another
checkpoint: accept evidence-backed delivery-skill proposals for investigation
and record all other proposals as backlog. This disposition prepares evidence
or ticket text only. It never changes product code, creates a work item, or
installs a skill candidate.

For each accepted proposal, write the ticket text: a title and description to
paste into the tracker, following the human-facing output rules.
For an accepted proposal whose target is the delivery skill or a bundled
workflow, write instead:

- the exact qualifying Lessons lines;
- links to the primary evidence;
- the behaviour that should change and explicit non-goals;
- `Next: /delivery improve <KEY or EPIC>`.

Retro never drafts or installs the candidate.

## Checkpoint

In a single-step retro, the operator decides each proposal. In continuous mode,
the standing run authorization applies the safe dispositions above. Nothing is
applied in either mode. Accepting a proposal approves investigation, not a patch
and not installation.

## Ledger writes

- Decisions: link the engineering postmortem and its evidence scope.
- Lessons: one line per class, including candidates, with its decision.
- Lessons: one line per dismissed-finding pattern with its confidence.
- Lessons: one line per token-cost finding presented, with its decision.
- Lessons: one line per SOP and spec sync candidate presented, with its source
  link, suggested target, and decision.
- Lessons: one line per stage model evaluation finding presented, with its
  decision.
- Keys: status `[retro done]` for every key in scope that had finished.

## Terminal stops

| Stop | Message | Next command |
|------|---------|--------------|
| No ledger | No delivery record for <KEY> | None |
| Nothing finished | Nothing in <KEY> has finished yet | `/delivery status <KEY>` |

## Never

- Edit delivery, the factory, review standards, contributor rules, or the
  conductor in this session.
- Treat acceptance of a retro proposal as approval to install an improvement.
- Create work items. Write the text; the operator creates them.
- Edit repository docs, ADRs, runbooks, or `openspec/specs/` during retro. A
  SOP or spec sync candidate is proposal or ticket text only.
- Attribute a mistake to a person. Classes describe the environment.
- Propose a check you cannot show would have failed on a real past case.
- Trade a gate, a review, a holdout, or a quality check for a token saving.
- Edit model catalogues, model overrides, or routing policy during retro, or
  adopt a cheaper model without a paired benchmark.
