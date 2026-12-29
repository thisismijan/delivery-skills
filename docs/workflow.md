# Workflow

`/delivery` is the only command to remember. It routes into stage skills,
records state under the target repository's `.delivery/runs/`, and stops for
operator-owned decisions. Plain-language requests (such as "what is the status?"
or "groom this idea") are routed deterministically by `entry-route.ts`, and
starting in a multi-repo parent workspace uses `workspace-repos.ts` to discover
git repositories and ask you to pick one when multiple candidates exist. The
live cheat-sheet is `/delivery help`, from
`skills/delivery/reference/help.md`.

## Path

1. **Install and doctor.** [Getting started](getting-started.md).
2. **Init.** Confirm one work-item provider. Use `/delivery init --quick`
   (`delivery-init.ts --quick --work-items <id>`) for single-confirmation setup
   or `/delivery init` for full placement, board-map, worktree-file, and
   sandbox setup. Local files need no service. Optionally pass
   `--scaffold-project-skills --confirm-project-skills` to scaffold target-repo
   `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`
   blueprints and calibrate them for autonomous decisions.
3. **Research & Shape.** Run `/delivery research <idea>` (read-only) to test an
   ask against standing `/design-principles` and `/project-goals` with live
   primary sources or an isolated spike and a validated max-6-line `SHIP` /
   `REJECT` / `SPIKE MORE` decision memo. Then run `/delivery <idea>` or
   `/delivery discover` / `groom` until the atomic ticket plan is honest.
   Discovery runs a solution-shape check (splitting deterministic steps for
   plain code from judgment steps), checks external build-readiness
   prerequisites (stopping at `Not ready` when unaccepted gaps remain), and
   records `## Baseline` and `## Readiness` in the one-pager.
4. **Approve the plan.** That is the single routine delivery authorization for
   the run. It authorizes landing a change only through the land gate: a person
   approved it on the forge, its pipeline passed, readiness gave GO, and
   reviewers have settled, all at the same commit. It never authorizes any other
   merge, closing work items, release-risk acceptance, bypassing a gate, or
   installing a skill candidate. Tickets move forward on the confirmed board map
   as stages finish.
5. **Auto.** `/delivery auto <key>` creates approved items, fans out
   independent tickets concurrently (one isolated git worktree and worker per
   ticket, at most `maxParallelWorktrees` at a time, default 4, 2 at `min` and 8
   at `max`, override with `MAX_PARALLEL_WORKTREES`) using the host's
   `worker.dispatch` capability (`local-worktree` host-managed worktrees on the
   same machine; `remote-worker` fails closed unless a verified remote
   reconciliation adapter is registered), then drafts, builds, and reviews each
   ticket as [How one ticket moves](#how-one-ticket-moves) and
   [Review loop](#review-loop) describe, and monitors the exact-head pipeline
   without polling. It does not ask whether to proceed between stages, and
   decides simple, reversible, and discoverable work itself. Worker journals live
   at `.delivery/workers/<run>/<key>.md`.
6. **You approve; auto lands.** Approve the change on the forge. Under
   `/delivery auto`, delivery squash-merges it once readiness gave GO and the
   pipeline passed at that same commit. Outside auto, you merge. Delivery never
   closes or resolves threads.
7. **After merge.** Delivery monitors the exact merged revision on the default
   branch. An attributable in-scope failure fixes forward through a new
   reviewed change within a bounded budget; ambiguous, unrelated, transient,
   out-of-scope, or exhausted failures escalate. After success it runs
   `/delivery archive`, `verify` (carrying readiness baselines into the Signals
   `Before` column and supporting optional dark-launch verification on one
   rubric without acting on dark-launch outputs), `retro`, and optionally
   `improve` with a separate install/rollback approval.

Resume with `/delivery <KEY>` or `/delivery auto <key>`. Do not skip a failed
gate.

## SDLC

Approval of the final groomed plan authorizes routine progression through
delivery, including landing changes a person approved. Independent tickets run
concurrently. Policy lives in
[`skills/delivery/SDLC-CONSTITUTION.md`](../skills/delivery/SDLC-CONSTITUTION.md)
(the policy kernel) and frozen scope lives at
`.delivery/runs/<id>.run-contract.json`.

```mermaid
flowchart TD
  start["/delivery"] --> detect["Detect entry"]
  detect -->|"read-only research"| research["research: empirical-research"]
  detect --> ledger["Reconcile ledger in .delivery/runs/"]

  research -->|"SHIP memo"| discover

  ledger --> discover["discover"]
  ledger --> triage["triage"]
  ledger --> groom["groom"]
  ledger --> draft["draft"]
  ledger --> execute["execute"]
  ledger --> review["review"]
  ledger --> address["address-comments"]
  ledger --> ship["ship"]
  ledger --> archive["archive"]
  ledger --> verify["verify"]
  ledger --> retro["retro"]
  ledger --> improve["improve"]

  discover -->|"operator yes on one-pager"| groom
  triage -->|"ready brief"| draft
  groom -->|"one plan approval"| wave["Ready tickets"]
  wave -->|"independent"| worktrees["Parallel isolated worktrees"]
  wave -->|"true blockers"| draft
  worktrees --> draft

  draft --> assess["Assess ticket and size"]
  assess -->|"too large"| split["Split required; human creates tickets"]
  assess --> feasible["Feasibility"]
  feasible --> seams["Select the smallest complete test seams"]
  seams --> spec["Author change contract, tests-first"]
  spec --> challenge["Challenge the approach"]
  challenge -->|"sound, or gaps added as scenarios"| drafted["Contract linked"]
  challenge -->|"first rethink: revise"| spec
  challenge -->|"second rethink"| approachStop["Person chooses the approach"]

  drafted --> execute
  execute --> resume["Reconcile MR, tests, gates, dirty tree"]
  resume --> red["Write tests, prove red"]
  red --> green["Implement; green, lint, typecheck, bar-guard"]
  green --> mr["Push and open one non-draft MR"]

  mr --> commentWait["Wait up to 30m for MR comments (or carry on early when comments arrive)"]
  commentWait --> review
  review --> scope["Whole change, or delta after fixes"]
  scope --> maxPass["correctness review pass"]
  maxPass -->|"pinned to change head"| mrReview["mr-review"]
  mrReview -->|"ready and no unanswered MR comments"| ship
  mrReview -->|"findings or MR comments"| address["address-comments (all comments in one batch)"]
  address -->|"cumulative gates, no review"| review
  address -->|"same assumption again"| reexamine["Re-examine the approach"]
  reexamine -->|"new approach"| review
  reexamine -->|"still repeats"| escalate

  ship -->|"GO"| changePipeline["Exact-head pipeline"]
  ship -->|"NO-GO"| address
  changePipeline -->|"passed"| mergeWait["Human approves; auto lands"]
  changePipeline -->|"repairable"| address
  mergeWait --> mergedPipeline["Exact merged-revision pipeline"]
  mergedPipeline -->|"passed"| archive
  mergedPipeline -->|"repairable"| recovery["New reviewed recovery change"]
  recovery --> review
  mergedPipeline -->|"ambiguous or exhausted"| escalate["Escalate with evidence"]
  archive --> verify
  verify --> retro["retro: learning postmortem"]
  retro -->|"accepted delivery lesson"| improve
  improve -->|"isolated candidate"| applyWait["Operator apply, reject, or rollback"]

  classDef human fill:#fff4ce,stroke:#8a6d1d
  classDef stop fill:#f3f3f3,stroke:#666
  class split,mergeWait,applyWait,escalate,approachStop human
  class start,ledger stop
```

### How one ticket moves

1. **Draft.** Writes the OpenSpec change and selects the smallest complete
   test seams. Then a read-only frontier reviewer tries to break the planned
   approach: gaps become scenarios or out-of-scope notes; a failed approach is
   revised once, then stops for a person. Tickets rated low complexity skip
   this check.
2. **Build.** Commits characterization tests for planned existing files no test
   references, then writes failing tests, implements, and runs tests, lint, and
   typecheck. Plan drift, red zones, and `bar-guard.ts` pass before pushing and
   opening a non-draft change request.
3. **Wait for MR comments, then first review.** `scripts/mr-comment-wait.ts`
   waits up to `MR_COMMENT_WAIT_MINUTES` (default 30) for external MR comments
   (carrying on early once comments arrive). Then `/code-review-max` runs up to
   four lenses over the whole change and `/mr-review` judges the approach
   (deduplicating against existing MR discussions). Findings are posted as
   comments; unprovable candidates become needs-validation items.
4. **Address all comments in one batch.** Every open comment on the MR (both
   external MR comments and published `/mr-review` findings) is classified
   together. A bug gets a failing test commit and a fix commit. The round runs
   tests, lint, and typecheck across the whole branch, and no review of its own.
   A repeated broken assumption triggers a premise re-examination; breaking it
   again stops the run.
5. **Delta review.** Reads only what changed since the last review when safe
   (`review-scope.ts` delta mode); otherwise runs a full review again, repeating
   until ready up to the level's review-round limit.
6. **Readiness and landing.** Release readiness reads the whole change and
   gives GO or NO-GO with a rollback plan. Once a person approves on the forge
   and the exact-head pipeline passes, auto squash-merges it.

## Target-repo project skills across the SDLC

Target repositories can opt in to three host-neutral, version-controlled skills
under `.agents/skills/`: `design-principles`, `project-goals`, and
`empirical-research`. Once calibrated, every SDLC stage consults them without
ever letting a feature branch weaken its own standards:

| Stage | How target-repo project skills participate |
|-------|--------------------------------------------|
| `init` | Reports calibration status; writes templates only when explicitly confirmed (`--scaffold-project-skills --confirm-project-skills`) and runs a short calibration interview to fill repo-specific invariants and subsystem scorecards. |
| `research` | Read-only `/delivery research <idea>` grounds the ask in standing `/design-principles` and `/project-goals`, writes a 2-line falsifiable hypothesis, runs live primary-source checks or scratch spikes (tagging unverified claims `[UNVERIFIED]`), validates a max-6-line `SHIP` / `REJECT` / `SPIKE MORE` decision memo via `scripts/project-skills.ts check-memo`, and proposes at most one 1-line patch back to standing skills. |
| `discover` | Grounds the one-pager and trade-offs against calibrated `/design-principles` and `/project-goals` (including non-goals). |
| `groom` | Uses `/design-principles` and `/project-goals` to calibrate ticket boundaries, priorities, and measurable acceptance criteria. |
| `draft` | Loads default-branch skills via `project-skills.ts load-default` to check anti-patterns, invariants, non-goals, and observable done contracts; passes `format-default` into `approach-challenger`. |
| `execute` / `quick` | Writes default-branch skills to `<reviewDir>/project-skills.md` and passes it via `review-packet.ts --context` into `implementer` (in `/execute`) and `holdout-reviewer` (in `/delivery quick`) so implementation and holdout review enforce default-branch invariants, anti-patterns, and observable done contracts. |
| `review` | `/code-review-max` and `/mr-review` ingest default-branch skills alongside `REVIEW.md`, enforcing repo invariants and flagging `branchModifiedSkills` when a feature branch attempts to relax project skills. |
| `ship` | `release-readiness` checks default-branch `/project-goals` Subsystem Scorecards and Observable Done Contract alongside exact-head CI before issuing `GO`. |
| `verify` | `post-merge-verify` validates default-branch `/project-goals` pass bars and zero-regression gates against the merged revision. |
| `retro` | Reviews `decisions.md`, review outcomes, and the 30-day calibration loop; outputs proposal-only 1-line additions or prunes for `/design-principles` and `/project-goals` (never auto-edits them). |

`SDLC-CONSTITUTION.md` and deterministic gates always take precedence if a
target-repo skill conflicts with human-owned boundaries or safety invariants.

## Learning while the factory runs

The factory is meant to make the operator a stronger engineer, even when they
are not writing the code.

- **The factory takes simple decisions.** Facts, one viable path, and cheap
  reversible defaults are decided, logged as agent-owned, and not asked.
- **Escalate only what you must own.** Product intent, irreversible trade-offs,
  approving a change, release risk, and skill install stop for you. Everything
  else continues.
- **When it does stop, decide before you see a preferred answer.** The brief
  opens with evidence, options, and trade-offs. When a host renders the options
  in a clickable choice widget, neither the widget nor the surrounding text
  shows a recommended label, default, pre-selected choice, or leading phrasing
  before you pick. The recommendation comes after you pick (in the next turn),
  followed by a keep-or-switch confirmation whenever a widget pick or a
  disagreement occurred.
- **Ground every trade-off in this codebase.** An escalated question names the
  module, file, or domain term the choice will touch.
- **Keep a decision log.** Grooming writes `decisions.md` for both agent-owned
  decisions and your picks. Retro reads it when it reconstructs the engineering
  story.
- **Look back as a case study.** After merge, retro writes an engineering
  postmortem covering the problem, attempted models, counterexamples, design
  evolution, final invariants, DSA complexity, and system-design trade-offs.

A failed gate is never dressed up as an option.

## Review loop

| Step | What happens | Review |
|------|--------------|--------|
| Draft | Spec and test seams, then a read-only frontier reviewer tries to break the approach. Gaps become scenarios; an approach that cannot be made complete is revised once, then stops for you | Approach challenge, skipped for low complexity |
| Build | Characterization tests for planned files no test references, failing tests, implementation, tests, lint, and typecheck, then plan drift, red-zone, and `bar-guard.ts` checks | Push and open a non-draft MR; wait up to 30m (`mr-comment-wait.ts`) for MR comments |
| First review | `/code-review-max` lenses, then `/mr-review` (deduplicating against existing MR discussions) | The whole change |
| Address comments | A test commit and a fix commit per bug across all open MR comments and `/mr-review` findings in one batch, then tests, lint, and typecheck across the branch | None of its own |
| Delta review | `/code-review-max` and `/mr-review` again | Only what changed since the last review, when it is small and stays in reviewed files with nothing sensitive; otherwise the whole change |
| Readiness | GO or NO-GO with a rollback plan, operational owner with unilateral rollback authority, in-flight cutover handling for stateful or one-way changes, and discovery baselines carried into the watch list | The whole change |

Address comments and later reviews repeat until the review says ready, up to
the level's review-round limit. Two rules keep that loop short:

- **A repeated assumption is re-examined, not patched.** The comment assessor
  labels each bug with the assumption it breaks. When an earlier round already
  broke the same one, the approach is re-examined before any fix; the same
  label after that stops the run (`review-rounds.ts`).
- **A later round reads only what changed** when that is safe
  (`review-scope.ts`). A merge of the base branch, a new file, a sensitive
  surface, a dependency, a one-way step, a weakened test, a large change, or
  the `max` level means a full review.
- **A rejection is not re-investigated.** A candidate the review disproved by
  reading the code is listed under `### Previously disproved` in later reviews
  of the same merge request, and is not judged again while the code it cited is
  unchanged and the claim is the same (`review-memory.ts`). The memory is kept
  under the worktree-local `.review/` and does not track fixed findings.

## Build safeguards

- **Characterization first** (`characterize.ts`). Existing files the plan names
  that no test references get tests pinning their current behaviour, which
  must pass on the current code and are committed before the change's tests.
  New files and already-referenced files cost nothing.
- **Plan drift** (`plan-drift.ts`). Files changed outside the plan, and a
  low-complexity change that grew past the contained-diff limits, are reported
  to the holdout reviewer and in the change description. Drift alone does not
  stop the run.
- **Risk zones** (`risk-zones.ts`). With an owner-drawn `.delivery/zones` map,
  a red zone in the plan or in the build's diff stops for a person's approval,
  and every review lens runs on it. A yellow zone in the plan gets a
  characterization pass even when a test names the file.
- **Conflicts** (`branch-update.ts`). A conflicted change is squashed, rebased,
  and pushed with lease by script. Real conflicts go to one
  `conflict-resolver` agent, which stops for a person rather than drop either
  side's work.

A candidate the review cannot settle, because its harm depends on one fact the
repository cannot show, is kept as a needs-validation item rather than dropped.
It names the fact and a check the owner can run, and it never blocks the review
by itself. Release readiness stays NO-GO until a person acknowledges the item on
the merge request (`needs-validation.ts`).

## Levels

Choose how much a run spends with one word after the verb: `min`,
`standard` (the default), or `max`.

```text
/delivery auto max docs/prd/billing.md
/delivery auto min ABC-1234
/delivery min ABC-5678
```

| Level | Workers at once | Fix attempts | Review rounds | Review lenses | Implementer |
|-------|-----------------|--------------|---------------|---------------|-------------|
| `min` | 2 | 1 | 2 | Size alone never adds lenses | Standard tier; frontier when the change is justified as complex |
| `standard` | 4 | 2 | 3 | Measured from the diff | Standard tier; frontier when the change is justified as complex |
| `max` | 8 | 3 | 4 | Every lens on every change | Frontier |

Use `min` for small, low-risk tickets where cost matters more than time, and
`max` for urgent or intricate work where time matters more than cost. The
level is frozen with the approved plan; resuming at another level stops with
"this run was approved at the min level" until you approve a new plan version.
`MAX_PARALLEL_WORKTREES`, `MAX_FIX_ATTEMPTS`, and `MAX_REVIEW_ROUNDS` still
override one setting.

No level changes:

- Holdout review, the `/code-review-max` and `/mr-review` chain, and the
  frontier model for review.
- Every review lens on a change that touches a sensitive surface (Data,
  Contract, Config, Auth, Crypto, Infra), changes a dependency, is one-way, or
  was not fully classified.
- Release-readiness lenses, the readiness GO and its rollback plan, and the
  land gate.
- Fast models stay evaluation-only.
- Every decision that belongs to a person.

## Run spend budget

Separate from the level, each run can track labelled spend and pause at
checkpoints. `BUDGET_MODE` defaults to `report`: print the spend brief and
continue. Set `BUDGET_MODE=enforce` with a positive `BUDGET_LIMIT` to pause at
the soft ceiling (once per ceiling), the hard ceiling, and before a fan-out
batch that would cross the limit. `BUDGET_UNIT` is `usd`, `tokens`, or
`dispatches`. `BUDGET_SOFT_FRACTION` defaults to `0.5`.

Spend capture runs in `report` and `enforce` whether or not
`ROUTING_PROFILING` is on. A pause sets `[paused: budget]` and asks you to
carry on (soft or unmeasured only), raise the limit, or stop. It never kills the run.
`scripts/run-spend.ts` owns `check`, `preflight-batch`, `record`,
`raise-ceiling`, `confirm`, and `estimate`. See
[Reference](reference.md#cost-control-scripts).

## Cost controls and model spend

Live dispatch reads the exact model identifiers the runtime advertises into
`.delivery/routing/model-inventory.json`, then resolves the required capability
through `factory/model-catalogue.json`. Diagnostic shadow profiling defaults
off. Set `ROUTING_PROFILING=always` only when collecting evaluation evidence; a
cheaper shadow recommendation is recorded, never dispatched. Each recorded task
captures wall time automatically, overlays host token and cost figures when the
runtime writes them, and otherwise stores character counts of named artifacts.
Scripted skipped workers are still recorded, and the run scorecard counts them
and never estimates tokens saved. Run spend budget checkpoints are separate from
this diagnostic path.

Fast catalogue models stay evaluation-only until representative-run scores for
that exact candidate clear the 90 percent bar with at least five reversible
cases and no critical misses, followed by `fast-dispatch.ts promote` with an
exact operator promotion approval. Safety floors keep auth, crypto, migration,
concurrency, distributed-state, weak-verification, holdout review, and
irreversible work on the frontier recommendation. Public rankings, unscored
fixtures, and test-repo stand-in rewrites never promote.

A bounded rename, import-only, or format-only unit is classified by
`mechanical-edit.ts` before any extra worker, and `apply-mechanical-edit.ts`
applies it without a model when it can prove the rewrite for TypeScript,
JavaScript, Python, Java, Go, C#, or Kotlin (including a Python function,
class, parameter, or local, a unique Java field or matching `From.java` type,
and a unique TypeScript, Python, Java, Go, C#, or Kotlin missing import).
Unproven units sit in `mechanical-edit-scoring.ts` and are exercised by
`mechanical-edit-test-repos.ts` (`test-repo-stand-in` never promotes) and live
model-run captures via `mechanical-edit-model-runs.ts`.

`/execute` skips the test-writer, red gate, and implementer on a proven
mechanical edit while keeping green, lint, typecheck, and holdout.

The retro's token cost review reads cost drivers every run already writes
(review rounds, repairs, packet sizes), so it costs nothing extra. Profiling
adds a frontier call per task, so leave it off by default: when you want real
token figures, turn it on for one representative run and read that run's
retro. Keep logging cheaper than the savings it finds.

`/code-review-max` starts independently adjudicated lenses on the standard
tier. Release-readiness lens subagents use that same resolved standard model;
`review-fanout.ts readiness` skips those subagents on an empty or proven small
reversible measured diff. The main conversation still decides GO or NO-GO.
`review-fanout.ts` chooses no lenses when the measured diff has no reviewable code, two essential lenses for a proven small
reversible change (at most 2 files, fewer than 50 changed lines, two-way, no
Data/Contract/Config/Auth/Crypto/Infra) or a contained one (at most 6 files, fewer
than 400 lines, two-way, none of those surfaces and no dependency change), and
all four lenses otherwise. Invalid input fails closed. Only a candidate at
Medium or above is verified by the main conversation; all-Low candidates go to
one standard-tier subagent.

A coverage check follows the lenses. Each lens lists the files it examined, and
`review-fanout.ts` finds any changed file no lens listed. Each one gets one
focused pass on the standard model, a failed pass is named in the review and
adjudication continues, and a later delta review carries forward files still
unexamined. The lists are the lenses' own reports, so the check shows a file
was reported as examined, not that it was read.

For pre-push review before opening a merge request, `/code-review-max --local`
(staged, unstaged, and untracked non-ignored working-tree changes) or
`/code-review-max <base>..<head>` freezes an immutable snapshot under
`.review/local/<slug>/` via `local-review.ts` and runs the same `diff-scan.ts`,
`review-fanout.ts`, parallel lenses, coverage check, and adjudication using
`--patch` without any forge credentials. Local reviews end with
`<!-- code-review-max:local=<slug> digest=<sha256> -->` and never satisfy
`/mr-review` or release readiness for a forge change.

`/address-comments` still classifies every in-scope comment. Resolved, empty,
acknowledgement-only, mention-only, URL-only, and emoji-only notes, and a
suggestion already in the file, never start the comment assessor. A
whole-body suggestion fence is applied without the implementer. A round that
changes the commit runs the cumulative gates but no review of its own: dual
review checks the fixes next and remains the only authority that may mark the
change ready. A reply-only round whose commit is unchanged stays draft and goes
straight to dual review. After the first review, `review-scope.ts` lets a
round review only what changed since the last review when that change is
small, stays in files the last review covered, and touches no sensitive
surface, dependency, one-way step, or weakened test. A merge of the base
branch, or the `max` level, always means a full review. A later review of the
same merge request does not re-investigate a rejection while the code it cited
is unchanged and the claim is the same: the review lists what it dropped under
`### Previously disproved`. That memory is for one merge request only. It lives
under the worktree-local `.review/`, so a fresh clone or another runtime starts
without it, and it does not track fixed findings.

`/draft` challenges the planned approach once before it is committed, unless
feasibility rated the change low complexity. A read-only frontier reviewer
looks for real inputs the approach would miss. Gaps become scenarios in the
spec; an approach that cannot be made complete is revised once, and a second
failure stops for a person to choose.

`/execute` applies a proven rename, unused or unique missing import, or
format-only unit without the test-writer or the implementer. That includes a
unique Python parameter or local, a unique Java field, a Java type whose
listed file name matches, a unique TypeScript, Python, Java, Go, C#, or Kotlin missing import, and format-only
through a repo Prettier, Ruff, or google-java-format binary, the Go standard formatter, repo-local `bin/csharpier`, `bin/ktfmt`, `bin/rustfmt`, `bin/php-format`, or `bin/swift-format` when names and
literals stay identical. Extract method, inlining, and a formatter that
changes names still use the implementer. Green, lint, typecheck, and holdout
still run.

`/delivery improve` judges a skill change on three runs per arm, alternating
which arm goes first, and extends to five only when the result is within 0.05
of the 90 percent bar (`paired-evaluation.ts`). One run per arm is refused.
Plans may also carry an optional `heldOut` arm (every held-out run must clear
90 percent with zero Critical misses), `evalCases` with per-case rationales,
and `groundTruthVersion` parity across arms.

`/groom` and `/draft` skip their assessors and analysts when a script already
has the verdict: a ticket that verifies, a size warning, recorded blockers,
or named authentication, authorization, secrets, credentials, OAuth, OIDC,
JWT, a data, schema, or database migration, or cryptography, TLS, PKI, X.509,
KMS, cipher, encryption, key exchange, or post-quantum. After the specs exist,
`generate-tasks.ts` writes `tasks.md` from the scenarios. OpenSpec authoring and
holdout still run when the ticket proceeds.

## Pipeline checkpoints

| Checkpoint | Evidence | On success | Repairable failure |
|------------|----------|------------|--------------------|
| Open change | Current pipeline for the exact change head | Continue release readiness, then land once approved (auto) or wait for a human merge | Repair the same branch, rerun invalidated gates, and monitor the new head |
| After merge | Default-branch pipeline for the exact merged revision | Archive, verify deployment, and continue to retro | Open a new draft recovery change and run the normal review and readiness path |

Missing or running evidence is a wait, not a pass. Delivery uses a host event
subscription when available; otherwise it ends with `/delivery auto <KEY>` so
you can resume later. It does not keep a process alive to poll.

A failure fixes forward only when evidence attributes it to the delivered
change, the repair stays inside the frozen run contract, and the attempt budget
has not been exhausted. Transient, unrelated, ambiguous, out-of-scope, and
exhausted failures stop with an evidence-backed escalation. Retrying a provider
job, reverting, and merging remain human decisions.

When the exact-revision pipeline has **failed** and needs diagnosis, auto
dispatches one standard-tier read-only worker with forge evidence paths. It
does not paste raw job logs into the conductor. The worker returns a bounded
envelope checked with `worker-result-bounds.ts check --root …`. The hint is
advisory; `pipeline-route.ts` decides. Running or successful pipelines never
dispatch that worker. Diagnosis runs whether or not `ROUTING_PROFILING` is on
and never replaces frontier holdout.

## Hand off a paused run to another machine

Export a paused run on the first machine, copy the bundle, and import it on the
second:

```bash
bun "$FACTORY_ROOT/scripts/state-handoff.ts" export <repo-root> <run-id> <bundle.json>
bun "$FACTORY_ROOT/scripts/state-handoff.ts" import <repo-root> <bundle.json>
```

Write the bundle outside the git working tree, for example under your home
directory, so it is never staged or committed. Export writes it with mode
`0600`.

The bundle holds the ledger, the frozen run contract, the run's spend record
(`<state-root>/runs/<run-id>.spend.json`) when one exists, the local work items
the ledger names (always read from `<repo-root>/.delivery/work-items/`, even when
`DELIVERY_STATE_ROOT` moves the runs), and the stamped review artifacts of its
open merge requests. It never holds lock files, host MCP inventories, or
environment variables.

Only a paused run can be exported. Every Keys row that is not finished must hold
a resting tag such as `[paused: …]`, `[stopped: …]`, `[waiting: …]`,
`[groomed]`, `[drafted]`, `[ready !N]`, or `[go !N]`; `[executing]`,
`[discovering]`, and any unknown tag refuse. Export also refuses while any of
`runs/<run-id>.md.lock`, `runs/<run-id>.lock`, `runs/<run-id>.spend.json.lock`,
or a `*.lock` under `workers/<run-id>/` exists.

Every file is scanned for secrets as soon as it is read, before any schema
check, so no error can echo one. The scan catches provider tokens, `key=` and
`Authorization: Bearer` lines, JWTs, private keys, URL userinfo, and long
high-entropy strings. Lowercase 40-character git SHAs, `sha256:` hashes, and
password-less `ssh://git@` remotes are allowed. Export and import refuse any path
that passes through a symlink. When the ledger has a `Run contract:` line, the
bundle must carry that exact contract. The error names the artifact, never the
secret.

Import validates everything before it writes anything: the secret scan, the
bundle schema, the paused-run check, the work items and review artifacts (each
must be named by the bundle ledger, and JSON content must parse), the review
stamps, the contract and constitution hashes, symlinks, the absence of local
locks, and that the bundle ledger keeps every local Stops and Approvals line. It
refuses a local ledger of equal or newer generation, a local contract that
differs or that the bundle does not carry, and a local spend record that is
equal or newer but different. It keeps a local work item or review file that
already exists. It writes the contract, work items, review files, and spend
record, then adopts the ledger in one locked write that keeps the bundle
generation. If any write fails, the files it created are removed and a replaced
spend record is restored.

## Skill efficiency

Alongside levels and run spend, delivery keeps recovery and session cost
honest:

| Helper | What it does |
|--------|----------------|
| Papercuts | After one failed recovery, file friction under the run state root; never open a tracker or forge item from filing alone |
| Worker result bounds | Cap advisory worker returns; require `--root` evidence paths when truncated |
| Conductor bootstrap | One Phase 1 script for next-action, spend snapshot, and contract identity |
| Skill quality | Allowlisted stage workflows need numbered soft-verified steps and an error-recovery table |
| Trajectory fixtures | CI-only checks that critical sequences still name the required scripts |
| Improve intake | Papercut groups and optional ablation arms may seed a candidate; apply stays human-owned |

The retro's cost review prints papercut counts and top `scriptOrSkill` groups
when reports exist, without inventing token figures, and runs
`cost-review.ts trends` to show chronological cross-run cost and drift trends
without mutating state. Retro Step `11a` also checks grooming `decisions.md`
and acknowledged `needs-validation` ledger lines to surface SOP and spec sync
proposals (`openspec/specs/`, ADRs, or runbooks) as proposal or ticket text
only, without editing repository documentation during retro. See
[Reference](reference.md#skill-efficiency-scripts) and
[Troubleshooting](troubleshooting.md#a-stage-keeps-hitting-the-same-failure).

## Verbs

| Command | Role |
|---------|------|
| `/delivery auto [idea \| KEY \| iid]` | Whole lifecycle; stops only for your decisions |
| `/delivery auto min\|max <...>`, `/delivery min\|max <KEY>` | The same at a cheaper or a faster, deeper [level](#levels) |
| `/delivery status [KEY]` | Where the run is, and what to type next |
| `/delivery sessions [KEY \| all]` | Current sessions, subagents by stage, models, and tokens (read-only) |
| `/delivery monitor [--port <port>]` | Localhost agent session monitor UI on `127.0.0.1` (read-only; default port `4319`) |
| `/delivery doctor` | Live readiness |
| `/delivery init` / `/delivery init --quick` | Target bootstrap and work-item confirmation (full or single-confirmation express) |
| `/delivery discover` / `triage` / `groom` | Shape work |
| `/delivery draft` / `execute` | Spec then build (execute is the build approval) |
| `/delivery review` / `address` / `ship` | Review and go/no-go |
| `/delivery walkthrough <iid>` | Optional: answer a few questions about the change before you merge it |
| `/delivery archive` / `verify` / `retro` | After you merge |
| `/delivery improve …` | Skill candidates; apply/rollback stay human-owned |
| `/delivery help` | Cheat-sheet |

## Walkthrough before you merge

The factory writes the change, so it is easy to merge one you could not
explain. `/delivery walkthrough <iid>` asks you three to five questions about
it, one at a time, drawn from its hard-to-undo parts, its acceptance
scenarios, and the alternatives its design turned down. It does not give the
answer first. A wrong or vague answer gets a narrower question, and after two
of those it explains, citing the file, and asks once more from another angle.
Say "just tell me" or "stop" at any point. It records how each question went
under `.review/`, and release readiness shows that for the same head. It is
never a gate: it changes no verdict, ticket, or ledger entry.

## Visual views of a run

When your host can show a visual artifact, ask for run status, a code review,
or a release readiness brief as a view instead of a long message. The view is
built from `scripts/view-export.ts`, a read-only command that prints a
schema-checked snapshot from `.delivery/` and `.review/` and writes nothing.
The files stay the source of truth: a view never records an approval, never
changes a ticket, and is rebuilt from the command after anything changes.

Evidence that is missing, stale (for an older head), or malformed is shown that
way, and its verdict stays empty. The view never fills a verdict from memory,
and the command exits 3 so a script cannot read an incomplete snapshot as a
pass. The command and its exit codes are in [reference.md](reference.md#structured-view-exports).

## Agent session monitor

Run `/delivery monitor` (or `/delivery monitor --port <1024-65535>`) to inspect
live agent sessions in a compact localhost dashboard bound strictly to
`127.0.0.1` (default port `4319`). It is a read-only entry: it does not require
`/delivery init`, `.delivery/work-items.json`, a run ledger, or an enforced
`mutation.guard`, and refreshing the monitor never mutates `.delivery/runs/`,
`.delivery/workers/`, or `.delivery/packets/`. Non-loopback `--host` flags and
privileged or out-of-range ports fail closed.

The monitor aggregates seven built-in session providers, isolating per-provider
failures (`available`, `degraded`, `absent`, or `failed`) and reporting honest
capability flags (`canKill`, `hasTokens`, `hasLiveActivity`) per session:

| Provider | Runtime | `canKill` | `hasTokens` | `hasLiveActivity` |
|----------|---------|-----------|-------------|-------------------|
| `delivery` | `local` | Active/idle workers when `.delivery/sandbox.json` is valid | Single-worker token-unit `.spend.json` (multi-worker runs show `Unavailable` per row to avoid double-counting) | When worker journal exists |
| `cursor-cloud` | `cloud` | Active/idle Cloud Agents via remote stop (`CURSOR_API_KEY`) | When reported by API (`Unavailable` if omitted or `feature_unavailable`) | Yes |
| `claude-code` | `local` | Live stoppable local PIDs (process-tree stop) | Deduplicated per `message.id` across main and subagent transcripts | When transcript activity exists |
| `claude-desktop` | `desktop` | No (read-only) | When local audit or transcript usage is present; otherwise `Unavailable` | Yes |
| `codex-cli` | `local` | Live matched `codex` PIDs (process-tree stop) | Monotonic rollout token counters across context compactions | Yes |
| `cursor-cli` | `local` | Live stoppable `agent` / `cursor-agent` PIDs (process-tree stop) | When recorded in read-only store/transcript; otherwise `Unavailable` | When store or transcript activity exists |
| `cursor-ide` | `ide` | No (read-only) | When composer context tokens exist; otherwise `Unavailable` | Yes |

Per-agent `Kill` and filtered `Kill All` controls require confirmation dialogs
listing exact target ids, skip `canKill: false` sessions (such as
`claude-desktop`, `cursor-ide`, and unsandboxed delivery workers), and enforce
loopback `Host`/`Origin` and `application/json` checks. See
[reference.md](reference.md#agent-session-monitor).

## Host difference

- **Tiered profiles:** every installed runtime carries a `read-only` or
  `full-lifecycle` profile in `runtime-manifest.json`. A `read-only` host runs
  discovery, triage, grooming, status, doctor, and read-only review briefings,
  and prints a structured handoff brief (naming the target host capability and
  exact next command) when a mutating stage is requested.
- **Claude Code:** mutating stages run after the adapter verifies its
  PreToolUse hook and you reload the session.
- **Claude Desktop:** installs cleanly with `adapters/claude-desktop/install.sh`
  (no Claude CLI, daemon restart, or preload). Without a local Code hook file
  it runs the `read-only` profile. With a local Code hook file it verifies the
  denial hook, installs native read-only judging agents into the linked agents
  folder when present, and enables `full-lifecycle`.
- **Codex:** mutating stages run after the adapter verifies its `hooks.json`
  `PreToolUse` hook, you reload Codex, and you trust the hook in `/hooks`.
- **Cursor:** mutating stages run after the adapter verifies `hooks.json` and
  you reload Cursor. On fresh Cursor Cloud Agent VMs where skills are mounted
  from the shared user store (`/cursor/stores/user/skills`) without a VM-local
  `~/.cursor/hooks.json`, run `bun "$FACTORY_ROOT/scripts/cursor-store-hook.ts" bootstrap "$FACTORY_ROOT"`
  to install and verify the VM-local hook before mutating stages. The optional
  plugin install (`adapters/cursor/install-plugin.sh`) also declares the
  judging agents read-only and keeps stage skills from starting unless asked.
  Until doctor shows Mutation guard as ready, only read-only discovery,
  diagnosis, and review briefing run. Do not merge, close, force-push,
  hard-reset, or mutate tracker state from the agent.
- **Session tools:** if the host exposes GitHub, GitLab, or Atlassian MCP
  tools, `/delivery doctor` records them and later stages prefer those tools
  for mapped operations. Merge, close, approve, and work-item status stay
  unused even when the host offers them. Native PR tools such as
  `ManagePullRequest` are also guarded against close/malformed status mutations
  and reconciled against existing branch changes so duplicate draft PRs/MRs are
  not opened.

## Stops that always need a human

- Product decisions, then one final plan approval
- Merge, or named release-risk acceptance for an exact head
- Building a change that reaches an owner-marked red zone
- Acknowledging a needs-validation item on a merge request, by its id in the operator's own words
- Failed-gate override
- Live skill install or rollback
- Tracker status transitions (open, close, done)

When two options are viable, delivery presents a decision brief: context,
pros/cons, DSA and system-design notes, and a recommendation that stays
withheld until you choose. A host may carry the options in a native clickable
choice widget, but before you pick, the widget and the prose around it show no
recommended label, default or pre-selected option, highlight, or leading
confirmation wording. After you pick, delivery reveals its recommendation, the
assumptions, and what would change it. After a widget pick, or a pick that differs
from its recommendation, it asks whether you keep or switch and records the
choice only after you answer. Ask for a
missing fact directly; do not invent a false choice.

Pipeline waits use host event subscriptions when available and otherwise end
the turn with one resume command. Delivery never sleeps or repeatedly polls.
It never treats an MR pipeline as proof that the merged default-branch revision
passed.
