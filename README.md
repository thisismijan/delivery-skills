# Delivery

A portable software-delivery skill pack for any LLM or agent runtime that can
load skills and satisfy a small capability contract. The workflow and safety
rules are runtime-independent; native commands, hooks, models, forges,
work-item systems, and spec tools are optional adapters or providers.

This pack does not run in a text-only chat. Deterministic gates need subprocess
execution. Mutating stages need an enforceable mutation boundary. Forge,
remote work-item, and review publication run only when those providers are
present.

The pack includes:

- `/delivery` — thin conductor, ledger, auto, retro, approval-gated improvement
- `/groom` `/draft` `/execute` `/address-comments` — portable factory stages
- `/code-review-max` `/mr-review` — dual-pass change review
- exact-revision pipeline monitoring before and after merge
- skill efficiency helpers: papercuts, bounded worker returns, failed-pipeline
  diagnosis offload, conductor bootstrap, stage trajectory checks in CI, and
  ablation-aware improve intake
- a bundled OpenSpec archive stage, which requires the OpenSpec CLI
- optional safeguards a repository opts into: a container sandbox for
  parallel workers and an owner-drawn risk zone map
- optional native agent installs, where an adapter offers them, that declare
  the judging agents read-only to the host
- tiered host profiles (`read-only` vs `full-lifecycle`) with handoff briefs
  so read-only desktop and chat runtimes run discovery, grooming, status, and
  review briefing safely while mutating stages require a verified denial hook
- multi-repo workspace discovery (`workspace-repos.ts`), deterministic
  plain-language entry routing (`entry-route.ts`), and read-only structured
  view exports (`view-export.ts` for `status`, `review`, and `readiness`)
- localhost agent session monitor (`/delivery monitor [--port <port>]`,
  default port `4319` on `127.0.0.1` loopback) aggregating live sessions across
  seven providers (`delivery`, `cursor-cloud`, `claude-code`, `claude-desktop`,
  `codex-cli`, `cursor-cli`, and `cursor-ide`) without mutating `.delivery/`
  ledgers or resume packets

## Install

```bash
git clone https://gitlab.com/Sheikh.Ahmed1/delivery.git
cd delivery
./install.sh --skills-dir .agents/skills
# ./install.sh --skills-dir /path/to/skills --adapter <name>
# ./install.sh --skills-dir /path/to/skills --provider <name>
```

`--skills-dir` is required. The installer never infers a host. Optional
`--adapter <name>` applies setup from `adapters/<name>/` after the generic pack
is in place. Optional `--provider <name>` selects a forge, remote work-item, or
spec-tool provider from `providers/<name>/`. Generic install includes none unless
selected. Named-host wrappers live with those adapters, not in the generic
interface.

What the installer does:

- Checks the pinned Bun version from `factory/package.json` and prints the
  exact install command when Bun is missing or unmatched.
- Runs `bun install --frozen-lockfile` in `factory/`, so every machine uses the
  same pinned dependencies.
- Copies each skill and the runtime into the destination, writing a managed
  manifest. Reinstalls replace only managed files.
- Installs the generic runtime beside the skills at `_factory/`, including its
  pinned runtime dependencies but excluding review scratch files.
- Writes `_factory/runtime-manifest.json`. The generic baseline advertises
  subprocess execution and keeps every unavailable capability fail closed;
  selected adapters and providers overlay only capabilities they can verify.
- Leaves unmanaged files and delivery state (`runs`, `candidates`, `versions`)
  untouched.
- Restores the previous install if validation or selected setup fails.

Reload the host session so the installed skills are picked up.

Host adapters, provider catalogs, workflow, examples, troubleshooting, and
reference live under [`docs/README.md`](docs/README.md),
[`adapters/`](adapters/README.md), and [`providers/`](providers/README.md).

## Quick start

1. Install Bun `1.4.2` and the pack into a skills directory your runtime
   loads. Prefer a named adapter wrapper when one exists; see
   [`adapters/`](adapters/README.md). Put
   `${DELIVERY_BIN_DIR:-$HOME/.local/bin}` on `PATH`.
2. Reload the host, enter the repository to deliver, and run:

   ```bash
   export FACTORY_ROOT="/path/to/skills/_factory"
   bun "$FACTORY_ROOT/scripts/doctor.ts"
   bun "$FACTORY_ROOT/scripts/work-item-config.ts" options \
     "$FACTORY_ROOT/runtime-manifest.json"
   bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items local-files
   ```

   `doctor` separates what is ready, what needs setup, host limitations, and
   actions that always remain human-owned. It reports credential presence only;
   it never prints credential values. It distinguishes read-only lifecycle
   from full lifecycle: an unpinned Bun version is a setup item, and mutating
   stages need a verified denial hook. Confirm one listed work-item provider;
   local files are always available, while Jira, forge issues, and custom
   providers appear only when the runtime substantiates them. The choice is
   stored in `.delivery/work-items.json` and is never inferred from remotes or
   credentials. `delivery-init.ts` idempotently adds `.delivery/` and `.review/`
   to the target repository's `.gitignore`, then reprints only unresolved
   doctor checks.
3. Invoke the `delivery` skill with `help`, `doctor`, `init`, `status`,
   `sessions`, or `monitor`. If the runtime exposes slash skills, use
   `/delivery help`, `/delivery doctor`, `/delivery init`, `/delivery status`,
   `/delivery sessions`, or `/delivery monitor` (read-only; runs even before
   `/delivery init` on `http://127.0.0.1:4319`).

Read-only stages can run with a smaller capability set. Mutating stages require
`mutation.guard` with `enforcement: "enforced"`. A missing capability produces a
configuration remedy instead of a guessed fallback.

### Capability prerequisites

A host can run this pack when it can:

- Load skills from the installed directory.
- Read and write the target repository, including `.delivery/` and `.review/`.
- Run subprocesses for deterministic gates (tests, verdicts, ledgers).
- Enforce a mutation boundary before any mutating stage. Hosts declare either
  a `read-only` profile (running discovery, grooming, status, and review
  briefing, and printing a handoff brief when a mutating stage is requested)
  or a `full-lifecycle` profile backed by a verified denial hook.
- Dispatch isolated mutating agents with an explicit working directory and
  environment (`worker.dispatch`). `local-worktree` runs host-managed parallel
  git worktrees on the same machine; `remote-worker` fails closed unless a
  verified remote reconciliation adapter is registered. This is required to
  run independent tickets concurrently.
- Confirm a repository work-item provider. Local files need no service.
  Continuous groom needs create and link support from a selected remote
  provider after plan approval. Missing providers stop at that boundary and
  keep completed artifacts.
- Run forge change and review operations through
  `scripts/forge-provider.ts`. When the host exposes matching session tools
  (MCP or equivalent), delivery plans those tools first and validates their
  output through the same operations. Generic skills never call a
  provider-native helper.

Portability means any host that satisfies those capabilities. It does not mean
the pack invents tools a host does not expose.

### Forge command

Every generic workflow reads and publishes forge state with one command:

```
bun "$FACTORY_ROOT/scripts/forge-provider.ts" <operation> <repoRoot> \
  "$FACTORY_ROOT/runtime-manifest.json" [input.json]
```

Operations: `find`, `read`, `pipeline`, `files`, `diff`, `commits`, `discussions`,
`anchors`, `approvals`, `create`, `set-draft`, `note`, `reply`, `land`, `failures`, `retry`.
Review evidence is fetched
one view at a time in the order the review skill names. Notes are dry-run,
shown, then posted one at a time after human confirmation (or standing
continuous-delivery authorization). Close and thread resolution stay
human-owned. Merge does too, except that `/delivery auto` lands a change a
person approved on the forge once its pipeline is green, through the gated
`land` operation. The gated `retry` operation reruns a failed pipeline once, only
when every failed job is known infrastructure and the run contract allows it.
Provider-native helpers are not generic workflow commands.

If the current session exposes matching integration tools, `/delivery doctor`
records them and later stages prefer those tools over CLI adapters. The result
is still schema-validated. A host tool that merges, closes, approves, deletes,
or changes work-item status is never used.

## Use

In the target repository (or in a parent workspace holding several git
repositories, where `workspace-repos.ts` lists candidates and asks you to pick
one):

```text
/delivery <idea, PRD path, or epic key>
/delivery auto <existing run key>
/delivery auto max <idea, PRD path, or key>
/delivery monitor [--port <port>]
/delivery help
```

`/delivery` invokes the stage skills through delivery descriptors. Slash names
are packaging sugar for hosts that load skills that way. Plain-language prompts
such as "what is the status of this run?" or "groom this idea" are routed
deterministically by `entry-route.ts`, while ambiguous requests ask one
clarifying question instead of guessing. When your host supports visual
artifacts, you can ask for run status, a code review, or release readiness as
a structured view built from read-only `scripts/view-export.ts`.

## Levels

A level sets how much one run spends to get a change done, in one word:
`min`, `standard`, or `max`. It changes parallelism, retries, review rounds,
review breadth, and the implementer model. It never changes what has to be
true before a change lands.

| Level | Workers at once | Fix attempts | Review rounds | Review lenses | Implementer |
|-------|-----------------|--------------|---------------|---------------|-------------|
| `min` | 2 | 1 | 2 | Size alone never adds lenses | Standard tier; frontier when the change is justified as complex |
| `standard` | 4 | 2 | 3 | Measured from the diff | Standard tier; frontier when the change is justified as complex |
| `max` | 8 | 3 | 4 | Every lens on every change | Frontier |

What the columns mean:

- **Workers at once**: how many independent tickets run in parallel
  worktrees.
- **Fix attempts**: how many times a failing gate is repaired before the run
  stops and asks you.
- **Review rounds**: review, address comments, and review again counts as one
  round; after this many without a ready verdict, auto stops and asks.
- **Review lenses**: how many of the four review lenses run. `standard`
  scales them with the size and risk of the diff. `min` drops only the lenses
  a large but otherwise low-risk diff would add. `max` runs all four on any
  change with code, and all four release-readiness lenses too.
- **Implementer**: the model that writes the code.

### Choosing a level

- **`min`** for small, well-specified, low-risk tickets when cost matters
  more than time: a backlog of chores, dependency bumps, copy changes. Expect
  more stops for you, because one failed repair or two review rounds ends the
  attempt, and a large epic takes longer with two workers.
- **`standard`** for everyday work. It is the default and matches how
  delivery ran before levels existed.
- **`max`** when time matters more than cost: an urgent epic with many
  independent tickets, or intricate changes where a stronger implementer pays
  for itself. It runs up to eight workers at once, so the machine needs the
  memory, CPU, and model rate limits for that.

### How to use a level

Put the level word right after the verb, or first:

```text
/delivery auto max docs/prd/billing.md    # a new run at max
/delivery auto min ABC-1234               # auto for one ticket at min
/delivery min ABC-5678                    # resume the next step at min
/delivery execute max ABC-91              # one step at max
```

With no level word, a new run is `standard` and an existing run keeps the
level it was approved at. The word only counts in those two positions, so an
idea such as "raise the max upload size" is left alone. Two level words
stop the command.

The level is frozen with the approved plan, and every worker runs at the
coordinator's level. Resuming at a different level stops with "this run was
approved at the min level", and continues at the new level only after you
approve a new plan version that records why. A single step on a ticket with
no approved plan uses the level for that step only.

To change one setting without changing the level, set its variable in the
environment delivery runs in: `MAX_PARALLEL_WORKTREES`, `MAX_FIX_ATTEMPTS`,
or `MAX_REVIEW_ROUNDS`. The variable wins for that setting, and the ledger
records it as an override.

Run spend is separate from the level. `BUDGET_MODE` defaults to `report`
(print labelled spend and continue). Set `BUDGET_MODE=enforce` with a positive
`BUDGET_LIMIT` to pause at soft, hard, and pre-fan-out ceilings without
killing the run. Optional `BUDGET_UNIT` (`usd`, `tokens`, or `dispatches`) and
`BUDGET_SOFT_FRACTION` (defaults to `0.5`) tune the ceiling. See
[docs/workflow.md](docs/workflow.md#run-spend-budget).

### Skill efficiency

The pack also keeps session cost and recovery honest without weakening gates:

- **Papercuts** — after one failed recovery, stages file structured friction
  under `<state-root>/runs/<run-id>/papercuts/` (`papercut.ts`). Filing never
  opens a tracker or forge item; improve and the retro can consume the reports.
- **Bounded advisory returns** — research and CI-diagnosis workers return a
  size-capped envelope (`worker-result-bounds.ts`); overflow stays in artifacts
  named under `--root` paths.
- **Failed-pipeline diagnosis** — on a failed exact-revision pipeline only,
  auto dispatches one standard-tier read-only worker; `pipeline-route.ts`
  stays authoritative.
- **Conductor bootstrap** — Phase 1 runs `conductor-bootstrap.ts` once after
  the ledger reconcile for next-action, spend, and contract identity.
- **Trajectory fixtures** — CI contract tests check critical script sequences;
  they never block a live run (`trajectory-check.ts`).
- **Improve ablation and papercut seeds** — paired evaluation may carry an
  ablation arm; `improve-intake.ts seeds` lists papercut groups that may seed
  a candidate (install stays operator-gated).

See [docs/workflow.md](docs/workflow.md#skill-efficiency) and
[docs/reference.md](docs/reference.md#skill-efficiency-scripts).

To see the values:

```bash
bun "$FACTORY_ROOT/scripts/levels.ts"                       # every level
DELIVERY_LEVEL=max bun "$FACTORY_ROOT/scripts/config.ts"    # effective settings
```

### What no level changes

- Holdout review, the `/code-review-max` and `/mr-review` chain, and the
  frontier model for review.
- Every review lens on a change that touches a sensitive surface (data,
  contracts, config, auth, crypto, infrastructure), changes a dependency, is
  one-way, or was not fully classified. `min` on an auth or crypto change gets
  the same four lenses as `standard`.
- Release-readiness lenses, the readiness GO and its rollback plan, and the
  land gate.
- Fast models stay evaluation-only. `min` saves through parallelism, retries,
  and review breadth, not by using a cheaper model than `standard` does.
- Every decision that belongs to a person.

## Continuous delivery

Use `/delivery <idea-or-PRD>` for new work or `/delivery auto <key>` to resume
existing work. Add `min` or `max` after the verb to choose the run's
[level](#levels). The skill decides simple, reversible, and discoverable work itself. It only
stops you for product intent or a hard-to-reverse trade-off. Those stops open
with the options and trade-offs first. After you pick, it shows its own
recommendation and why, and you can change your mind. It then presents the
final atomic ticket plan.
Your approval of that plan is the single routine delivery
authorization for the run.

After approval, it automatically:

1. Creates or reuses exactly the approved work items and dependency links
   through the repository's confirmed provider. Each new item is assigned to
   you and, where the tracker supports it, placed under the epic the run
   started from. When the repository
   records a board or milestone, the item is also planned into the current
   sprint or that milestone. The brief names any item that could not be
   placed.
2. Finds every ticket whose real blockers are already merged.
3. Starts independent tickets concurrently, one isolated git worktree and
   worker per ticket, at most `maxParallelWorktrees` at a time (default 4,
   2 at `min` and 8 at `max`, override with `MAX_PARALLEL_WORKTREES`). True
   blockers remain ordered.
4. Takes each ticket through draft, build, review, and readiness, as
   [How one ticket moves](#how-one-ticket-moves) describes, and monitors the
   merge request pipeline at its exact head revision.
5. After the change lands, monitors the default-branch pipeline at the exact merged
   revision before archiving the change, verifying the deployment, writing the
   engineering retro, and preparing any evidence-backed delivery-skill
   improvement candidate.

It does not ask whether to proceed between those stages. It stops only when:

- a product decision is still needed before the final plan;
- a failed gate cannot be repaired safely inside the approved contract and
  bounded attempt budget, or evidence is missing or contradictory;
- a release requires explicit risk acceptance;
- a change's plan or diff reaches an owner-marked red zone that no person has
  approved for that change;
- a change is waiting for a person to approve it on the forge (auto then
  lands it once its pipeline is green);
- an evaluated skill candidate is ready for exact install or rollback approval.

Plan approval authorizes landing a change only through the land gate: a person
approved it on the forge, its pipeline passed, readiness gave GO, and
reviewers have settled, all at the same commit. Reviewers have settled when no
comment is waiting for a reply and either every reviewer who commented
approved after the last reply or the change has been quiet for
`REVIEW_SETTLE_MINUTES` reviewing minutes (see [reference](docs/reference.md)). It never authorizes any other merge, closing work items,
release-risk acceptance, bypassing a gate, or installing a skill candidate.

### How one ticket moves

1. **Draft.** Writes the OpenSpec change and selects the smallest complete
   test seams. Then a read-only frontier reviewer tries to break the planned
   approach: it looks for real inputs in the codebase the approach would miss.
   Each gap becomes a scenario in the spec, or is stated as out of scope. An
   approach that cannot be made complete is revised once; if the revision
   still cannot, the draft stops for you to choose. Tickets that feasibility
   rates low complexity skip this check.
2. **Build.** When the plan touches existing files no test references, first
   commits characterization tests that pin what those files do today. Then
   writes the change's tests and proves they fail, implements, and runs tests,
   lint, and typecheck. The build is compared with its plan: files outside it
   are reported, and a change that touches an owner-marked red zone stops for
   a person's approval. One independent holdout review checks the result
   against the spec before the merge request opens as a draft.
3. **First review.** `/code-review-max` runs up to four lenses over the whole
   change, then `/mr-review` judges the approach. Findings are posted as
   comments. A candidate whose harm depends on one fact the repository cannot
   show is kept as a needs-validation item, with that fact and a check the
   owner can run. It has no severity and does not block the review.
4. **Address comments.** Each comment is classified. A bug gets a failing
   test, then a fix, each as its own commit, with any formatting and spec
   update in the fix commit. The round then runs tests, lint, and typecheck
   across the whole branch, and no review of its own. If a bug breaks the
   same assumption an earlier round already broke, the approach is
   re-examined before any patch. The same assumption breaking again after
   that stops the run for you.
5. **Later reviews.** The next review reads only what changed since the last
   one when that change is small, stays in files the last review covered, and
   touches nothing sensitive, no dependency, no one-way step, and no weakened
   test. The reviewers confirm each earlier finding is fixed. Anything else,
   a merge of `main`, or the `max` level means a full review again. Steps 4
   and 5 repeat until the review says ready, up to the level's review-round
   limit.
6. **Readiness and landing.** Release readiness reads the whole change and
   gives GO or NO-GO with a rollback plan. Once a person approves the change
   on the forge and its pipeline is green, auto squash-merges it. A change
   that falls into conflict is squashed, rebased onto its target, and pushed
   with lease by script; one conflict-resolver agent runs only for real
   conflicts, and the green gate and a delta review rerun. If someone else
   moved the branch, auto stops rather than overwrite it. Before you approve,
   `/delivery walkthrough <iid>` can check that you understand the change: it
   asks a few questions about it one at a time, never answering first, and
   release readiness shows how they went. It is optional and never a gate.

What each review reads:

| Review | When | Reads |
|--------|------|-------|
| Approach challenge | Once at draft, unless low complexity | The spec and the codebase |
| Holdout | Once, before the merge request opens | The whole change, tests, and gate results |
| `/code-review-max` and `/mr-review` | First round | The whole change |
| `/code-review-max` and `/mr-review` | Later rounds | What changed since the last review, or the whole change when it needs it |
| Release readiness | Once, before landing | The whole change |

### Pipeline monitoring and recovery

Delivery treats the merge request head and the merged default-branch commit as
separate integration points. A green merge request does not prove that the
commit created by the merge is green. Evidence must name the exact revision
being evaluated.

While a pipeline is queued or running, delivery subscribes to host events when
available and ends the turn. It never sleeps or repeatedly polls. Without an
event subscription, it leaves `/delivery auto <KEY>` as the resume command.

When a pipeline fails, delivery uses job evidence and, where possible, a local
reproduction to classify the failure:

- An attributable, in-scope failure below the run's `maxFixAttempts` budget may
  fix forward. Before merge it repairs the existing change and reruns every
  invalidated gate. After merge it opens a new reviewed recovery change; it
  never pushes directly to the default branch.
- A transient, unrelated, ambiguous, out-of-scope, or budget-exhausted failure
  escalates with the revision, failed checks, sanitized evidence, and suggested
  human action.

Provider job retries, rollback, an ungated merge, close, revert, and
protected-branch writes remain human-owned.

That same approval freezes a hashed run contract at
`.delivery/runs/<id>.run-contract.json`. Later stages check the hash. A ticket,
goal, or write outside that contract is a terminal stop until the operator
approves a new plan version.

Parallel workers never race to edit the shared run ledger. Each writes a
key-specific journal; the coordinator validates those journals against git and
the forge, then records the completed wave in one compare-and-swap update.
Dispatch follows the host's `worker.dispatch` capability: `local-worktree`
supports host-managed same-VM git worktrees (with or without a container
sandbox), while `remote-worker` fails closed until a verified remote
reconciliation adapter is registered. If the runtime cannot provide isolated
mutating workers, delivery stops with runnable fan-out commands rather than
silently processing independent tickets sequentially.

A worker's journal is also its heartbeat. A worker whose journal has not
changed for `WORKER_IDLE_MINUTES` is stopped as idle; one whose journal already
ends in a final status is finished, so its work is reconciled and kept rather
than redone. When the operator confirms a sandbox in `.delivery/sandbox.json`,
each worker runs in its own container that mounts only its worktree, with the
shared git config and hooks read-only so a worker cannot plant a program for
the host to run. Containers left by a coordinator that died are listed by
`/delivery doctor` and removed with `sandbox-run.ts reap`.

## Constitution and run contracts

[`skills/delivery/SDLC-CONSTITUTION.md`](skills/delivery/SDLC-CONSTITUTION.md)
is the short policy kernel for the whole lifecycle. Its machine-readable
companion,
[`sdlc-constitution.json`](skills/delivery/sdlc-constitution.json), maps each
commandment to a schema, gate, state-machine transition, contract test, or
explicit judgement boundary. Every stage loads the same version.

The constitution has highest precedence. The remaining order is the delivery
conductor, auto workflow, ledger contract, current stage spec, and stage skill.
Historical workflow notes are non-actionable. A lower-precedence instruction
cannot enlarge approved scope, claim a human-owned action, or override a
failed deterministic gate.

The kernel requires delivery to:

- stay inside approved scope and prefer the smallest complete vertical change;
- avoid speculative abstractions and adjacent cleanup;
- discover facts before asking for genuine product decisions;
- keep acceptance criteria and tests independent of implementation;
- run every mutation through an enforceable, attributable boundary;
- fail closed on missing, malformed, stale, or ambiguous evidence;
- run independent work concurrently and order only real dependencies;
- preserve security, validation, accessibility, recovery, and data protection;
- resume from durable artifacts rather than conversational memory; and
- record deviations with the affected invariant and a new approval.

Humans own approving each change and every merge outside the land gate in
`/delivery auto`, tracker close (closing, reopening, deleting, or moving a
ticket backwards), release-risk acceptance, failed-gate override,
and every live-skill install or rollback. Tickets move forward on the board
as delivery progresses, but only to the columns of a board map the operator
confirmed during `/delivery init`.

### Frozen scope

When the final groomed plan is approved, delivery writes
`.delivery/runs/<id>.run-contract.json`. It hashes the constitution plus the
approved goal, scope, non-goals, tickets, dependency graph, acceptance
criteria, permitted writes, approval evidence, and human-owned boundaries.
Draft, execute, review, and later stages verify that hash before acting.

A constitution mismatch, changed contract body, unknown ticket, or unapproved
write stops the run. To change scope, create a new plan version that names the
previous contract hash, explains the reason and affected invariant, and records
a new explicit approval. The previous contract remains durable evidence.

Runtime and CI checks use one command:

```bash
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

The compatibility preflight command delegates to the same doctor. For the
constitution-only runtime and CI check, use:

```bash
bun "$FACTORY_ROOT/scripts/sdlc-constitution.ts" preflight
```

The constitution helper also exposes `freeze`, `check`, and `report` for
run-contract creation, stage-boundary validation, and conformance evidence.
See the constitution itself for the canonical commandments; the README
deliberately does not maintain a second numbered rule catalogue.

## SDLC

`/delivery` is the only command to remember. It routes into the stage skills
below, records state in the target repository's `.delivery/runs/`, and stops for
operator-owned decisions. Approval of the final groomed plan authorizes routine
progression through delivery, including landing changes a person approved.
Humans still own approval, any other merge, closing work items, explicit risk
acceptance, and any live-skill install.

```mermaid
flowchart TD
  start["/delivery"] --> detect["Detect entry"]
  detect --> ledger["Reconcile ledger in .delivery/runs/"]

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
  red --> green["Implement; green, lint, typecheck in parallel"]
  green --> holdout["Independent holdout review"]
  holdout -->|"approve"| mr["Open one draft MR"]
  holdout -->|"fix twice on same premise"| premise["State premise, one observation"]
  premise -->|"no third fix until then"| holdout

  mr --> review
  review --> scope["Whole change, or only what changed since the last review"]
  scope --> maxPass["correctness review pass"]
  maxPass -->|"pinned to change head"| mrReview["mr-review"]
  mrReview -->|"ready"| ship
  mrReview -->|"blocked"| address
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

Human-owned stops, in order:

1. Product decisions while shaping the work, then one final groomed-plan
   approval.
2. Approving each change on the forge (auto lands it once green), explicit
   acceptance of a release risk, or acknowledging a needs-validation item by
   its id. Only that acknowledgement clears the item.
3. Installing or rolling back an exact delivery-skill candidate.

## Learning while the factory runs

The factory is meant to make the operator a stronger engineer, even when they
are not writing the code.

- **The factory takes simple decisions.** Facts, one viable path, and cheap
  reversible defaults are decided, logged as agent-owned, and not asked.
- **Escalate only what you must own.** Product intent, irreversible trade-offs,
  approving a change, release risk, and skill install stop for you. Everything else
  continues.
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
  decisions and your picks. The closing summary recaps it. Retro reads it when
  it reconstructs the engineering story.
- **Look back as a case study.** After merge, retro writes an engineering
  postmortem: the problem, the attempts, what disproved them, and the data
  structure and system-design lessons.

A failed gate is never dressed up as an option.

## Cost controls

The quickest control is the run's level (see [Levels](#levels)). The rest of
this section is what every level shares.

Default delivery keeps the expensive model for work that can change the
outcome: implementation when complexity is recorded as high, the challenge of
a drafted approach before any code is written, and the holdout review of new
code before the change request opens. Independent tests, security-sensitive
feasibility, and dual review before readiness still run. After the first
review, a comment round runs the cumulative gates but no review of its own;
the next review reads only what changed since the last one unless that change
is large, touches a new file, a sensitive surface, or a dependency, merges the
base branch, or the run is at `max` (see `scripts/review-scope.ts`). A bounded rename, import-only, or format-only
unit is classified by `mechanical-edit.ts` before any extra worker.
`apply-mechanical-edit.ts` applies it without a model when it can prove the
rewrite for TypeScript, JavaScript, Python, Java, Go, C#, or Kotlin:

- rename: a TypeScript or JavaScript identifier, a Python function, class,
  parameter, or local, a single Java type, method, or field, or one unexported
  Go identifier, C# declaration, or Kotlin declaration, when every reference
  is in the listed files. A unique Java type also renames `From.java` to
  `To.java` when the listed file name matches
- import-only: unused TypeScript or JavaScript imports, a unique missing
  TypeScript, Python, or Java import, unused Python top-level names, unused
  Java single-type imports, unused Go imports, a unique local Go package
  import, a unique repository C# type import, or a unique package-qualified
  Kotlin type import, when the rest of the file is unchanged
- format-only: spacing that leaves names and literals identical, using a
  repo Prettier, Ruff, google-java-format, `bin/csharpier`, `bin/ktfmt`, `bin/rustfmt`, `bin/php-format`, or `bin/swift-format` binary when one is present, and Go standard formatting

Rust, PHP, and Swift are format-only; their rename and import-only units stay on the
worker.

Anything the helper cannot prove — overloads, incomplete file lists, mixed
languages, star imports, a Python attribute or `exec`/`eval` of the same
name, `serialVersionUID`, extract method, or a repo formatter that changes
names or literals — keeps today's worker. Those units sit in
`mechanical-edit-scoring.ts`. `mechanical-edit-test-repos.ts` materializes
them as temporary git repositories and runs a paired baseline/candidate
loop. A local listed-file rewrite is recorded as `test-repo-stand-in` and
does not count toward graduation. Real scores come from
`mechanical-edit-model-runs.ts`: prepare the capture directory, dispatch
the live standard worker and the named fast catalogue model with
`model-catalogue.ts resolve fast <inventory> --evaluation`, drop the trees
and `capture-usage.ts` token files, then ingest naming that exact fast id.
Ingest refuses a non-fast model, character-only usage, and the stand-in
rewrite. The host must accept the exact candidate id as a dispatchable
model before the candidate arm. Inventory membership and evaluation
resolve are not a run. A refused host id produces no ingest JSON and
does not promote. A new exact id joins the fast tier with
`model-catalogue.ts register-fast <id>`. It stays evaluation-only until
`fast-dispatch.ts promote <corpus> <id> --approve <id>` writes it live
after an exact operator promotion approval. `muse-spark-1.3-medium` and
`haiku` are live after that path. Live resolve may return an advertised
alias the host accepts (`claude-haiku-5-5-medium` for Haiku). Composer stays evaluation-only. Scores do not carry to a
later version id. The worker never decides that its own job is menial.

A model does not start when a script can already prove the outcome:

- `/execute` skips the test-writer, red gate, and implementer on a proven
  rename, unused or unique missing import, or format-only unit, including a
  unique Python parameter or local, a unique Java field, a Java type
  whose listed file name matches, and a unique TypeScript, Python, Java, Go, C#, or Kotlin
  missing import. Green, lint, typecheck, and holdout still
  run
- `/groom` skips the explorer, grilling, and writer when the input already
  verifies as a ticket, including a fill of missing Out of scope and Blocked
  by as `None.`
- `/draft` skips the ticket assessor and feasibility analyst on a complete
  ordinary ticket, on recorded blockers, on a size warning, and when What to
  build or Acceptance criteria name authentication, authorization, secrets,
  credentials, OAuth, OIDC, JWT, a data, schema, or database migration, or
  cryptography, TLS, PKI, X.509, KMS, cipher, encryption, key exchange, or
  post-quantum. After the specs exist, `generate-tasks.ts` writes `tasks.md`
  from the scenarios so a model does not invent the task list
- `/address-comments` skips the comment assessor on resolved, empty,
  acknowledgement-only, mention-only, URL-only, and emoji-only notes, and on
  a suggestion already present in the file. A whole-body suggestion fence,
  including a `:-N+M` range, is applied without the implementer
- `/code-review-max` starts no review lenses when the measured diff has no
  reviewable code. `/delivery` release readiness does the same for empty and
  proven small diffs; a small code change still runs rollback in the main
  conversation

Holdout still runs on all new code before the change request opens. Composer
stays evaluation-only.

Each of those skips is recorded by `record-skip.ts` even when diagnostic
profiling is off. The run scorecard prints how many workers were avoided
and never estimates tokens saved.

Diagnostic shadow profiling defaults off so a ticket does not pay extra
frontier calls that cannot affect live dispatch. Set
`ROUTING_PROFILING=always` only when collecting evaluation evidence. Live
model selection and quality gates stay the same in both modes. Run spend
tracking in `BUDGET_MODE=report` or `enforce` does not need profiling: it
records labelled usage at stage boundaries and can pause at a budget
checkpoint.

The correctness review pins the advertised model list, resolves the standard
tier, then asks `review-fanout.ts` which lenses to start. A small reversible
change is at most 2 files, fewer than 50 changed lines, a two-way door, and
none of Data, Contract, Config, Auth, Crypto, or Infra. That case runs correctness and
security plus tests and specification. So does a contained change: reversible,
at most 6 files and fewer than 400 lines, with no sensitive surface or
dependency change. Larger, one-way, sensitive, or uncertain changes retain all
four lenses. Invalid input fails closed rather than guessing a cheaper pass.
Counts leave out the change's own OpenSpec and delivery files. When no lens
raises a candidate there is nothing to verify; when every candidate is Low,
one standard-tier subagent verifies them; a Medium or higher candidate is
verified by the main conversation.

A subagent re-reads its whole conversation on every step, so each file it
opens separately costs again on every later step. `review-packet.ts` bundles
what a role needs into one file. The test writer gets the work item and spec;
the implementer adds the diff so far and the gate result it answers; the
holdout reviewer adds the complete diff and gate evidence; the adjudicator adds
every lens's candidates. Review lenses keep the plain brief and diff, because
they read the code they check anyway.

When the implementer reports that a failing test contradicts the approved spec,
execute sends that one test back to the test writer instead of spending another
implementer fix on it. The test writer re-derives the value from the spec and
changes nothing if the test was right. The holdout review still checks every
test.

Skill files are reread on every load, so each `SKILL.md` body stays under the
recommended 5,000 tokens. Gates, stop conditions and hard rules stay in the
main file. Detail that only some runs need lives in the skill's `reference/`
folder, behind a one-line pointer that says when to read it, so a run loads it
only when that case arises. Each `SKILL.md` also has a size ceiling in
`factory/skill-size-ceilings.json`; growing one is a deliberate, reviewed step.
A malformed advisory subagent output gets one repair turn before it fails
closed, and a malformed gating output stops at once.

See [workflow](docs/workflow.md) and [reference](docs/reference.md) for the
operator knobs.

## Guarantees

Every gate fails closed. A malformed verdict, a missing artifact, or an
ambiguous match stops the run instead of guessing.

- **Tickets are atomic.** Each ticket is one vertical outcome with one to three
  Given/When/Then acceptance criteria, small enough for one fresh session.
  Oversized tickets stop at draft with a proposed split.
- **Independent tickets run concurrently.** Auto reserves each ready batch of
  at most `maxParallelWorktrees` tickets (default 4), starts one isolated
  worktree worker per ticket, and lets the coordinator serialize validated
  journal results into the shared ledger. It never silently falls back to
  sequential execution.
- **Tests come first.** The red gate runs a JSON argv command (never a shell
  string), requires exit code 1, and requires the output to name every new test
  file. A missing command, a timeout, or zero tests is not a red result.
- **Approval needs every dimension.** The holdout review approves only when the
  change is faithful to the spec, the tests are meaningful, the code matches the
  spec, and it is ready for main.
- **Execute opens a draft change request.** It is marked ready only after both
  review passes. Each fix is reviewed once, by the next review round, and a
  later round reads only what changed when that change is small and stays in
  reviewed files with nothing sensitive in it.
- **A repeated assumption is not patched again.** When a bug breaks the same
  assumption an earlier round already broke, the approach is re-examined
  before any fix, and the same assumption breaking after that stops the run. Release readiness refuses a draft change or a missing review
  verdict; an operator cannot stand in for a review.
- **Comments are handled once.** Every in-scope comment must be classified,
  with no missing, extra, or duplicate ids. Only replies from the factory's own
  account mark a thread handled, and a human follow-up brings it back into scope.
  A round that changes the commit runs the cumulative gates, then dual review
  checks the fixes. A reply-only round whose commit is unchanged stays draft
  and goes straight to dual review.
- **Published notes are jailed.** The review publisher posts only files under
  the target repository's `.review/` directory and refuses symlink escapes and
  secret-like filenames.
- **Run state is shared safely.** Ledgers use a generation number and refuse a
  stale write instead of overwriting another session's update.
- **Waiting never polls.** A running pipeline uses a host event subscription
  when available, then ends the turn. Delivery watches both the open-change
  head and the exact merged revision on the default branch. Attributable,
  in-scope failures fix forward within a bounded budget; the rest escalate.
- **Model routing reads the runtime, then the catalogue.** Each run records the
  exact model identifiers the current runtime advertises into
  `.delivery/routing/model-inventory.json`. The workflow still names the
  required capability (standard or frontier). The catalogue then picks an
  exact advertised identifier for that capability. On a single-model host that
  advertises only one model, delivery runs safely on that model while doctor
  explicitly reports single-model inventory rather than inventing fake tiers.   Diagnostic shadow profiling
  defaults off. Set `ROUTING_PROFILING=always` to collect evaluation evidence;
  only then is a cheaper shadow recommendation recorded, never dispatched.
  Run spend (`BUDGET_MODE`, default `report`) tracks labelled usage without
  needing profiling, and can pause at a budget checkpoint in `enforce` mode.
  Each recorded task captures wall time automatically, overlays host token and cost
  figures when the runtime writes them, and otherwise stores character
  counts of named artifacts. Scripted skipped workers are recorded even
  when profiling is off. After each task, the run scorecard refreshes with
  actual gate, repair, escalation, time, cost, and usage totals, plus the
  count of workers avoided. It never estimates tokens saved. It labels
  shadow quality and savings as unevaluated until a paired benchmark has
  actually run. The paired-evidence generator hashes fixed inputs and managed
  trees, reads captured usage and gate results, and measures output size
  instead of relying on hand-transcribed benchmark evidence.   A skill
  improvement is judged on three runs per arm with the arms alternating,
  decided by medians and the number of runs clearing the bar, and only a
  close call runs five. Plans may add an optional `heldOut` arm (every
  held-out run must clear 90 percent with zero critical misses so improvements
  do not overfit), `evalCases` with a non-empty rationale per case, and
  `groundTruthVersion` parity across every arm. Fast catalogue
  models stay evaluation-only until representative-run scores for that exact
  candidate clear the 90 percent bar with at least five reversible cases and
  no critical misses, then `fast-dispatch.ts promote` with `--approve` of
  that same id. Spark and Haiku are live after that path. Composer stays
  evaluation-only. A later version id is a new candidate. Live evidence is
  not mixed into that sample. Safety floors keep auth, crypto,
  migration, concurrency, distributed-state, weak-verification, holdout
  review, and irreversible work on the frontier recommendation. Live
  availability stays unchanged without an exact operator promotion approval
  naming the candidate. Public rankings, unscored fixtures, and test-repo
  stand-in rewrites never promote.
- **A fact the repository cannot show is named, not guessed.** A candidate
  whose harm depends on one such fact becomes a needs-validation item with the
  fact and one owner check. It carries no severity. Release readiness is NO-GO
  until a person acknowledges it on the merge request. A risk acceptance or
  `continuous-delivery: yes` does not clear it.
- **Rejections are remembered per merge request.** A candidate the review
  disproved by reading the code is not judged again in a later review of the
  same merge request while the code it cited is unchanged and the claim is the
  same. The memory is local to that merge request and does not track fixed
  findings.
- **Review spend follows demonstrated risk.** Independently adjudicated review
  lenses use the standard model tier. Release-readiness lens subagents use that
  same resolved standard model; `review-fanout.ts readiness` skips those
  subagents on an empty or proven small reversible measured diff. The main
  conversation still decides GO or NO-GO. `review-fanout.ts` chooses no lenses when the measured diff has no
  reviewable code, two essential
  lenses for a proven small reversible or contained change, and all four lenses
  otherwise. A coverage check then finds any changed file no lens listed as
  examined and gives it one focused pass; the lists are the lenses' own
  reports, so it shows a file was reported as examined, not that it was read.
  Reply-only comment rounds do not send an unchanged commit through duplicate
  gates. Dual review remains mandatory before readiness, and a later round
  reviews only what changed since the last review when that change is small,
  stays in files that review covered, and touches no sensitive surface,
  dependency, one-way step, or weakened test.
- **Owner-marked risk is respected.** With an owner-drawn `.delivery/zones`
  map, a change touching a red zone gets every review lens at any level, and
  neither its plan nor its diff is built past without a person's approval in
  the ledger. Plan approval does not count. A change planned in a yellow zone
  gets a characterization pass first. Without a map nothing changes.
- **Untested behaviour is pinned before it changes.** A planned existing file
  that no test references gets characterization tests that must pass on the
  current code, committed before the change's own tests.
- **A moved branch is never overwritten.** Every scripted push uses a lease on
  the head delivery last read.
- **Native PR tool mutations are guarded and reconciled.** `commit-guard.ts`
  blocks human-owned close and malformed status mutations on host-native PR
  tools (such as `ManagePullRequest`), and `change-publication.ts` reconciles
  existing open branch changes so native PR creation and forge-provider
  publication never open duplicate draft MRs or PRs.
- **Judges are declared read-only to the host.** Where an adapter installs the
  agents natively, every agent without write or command tools is declared
  read-only, so a host that enforces its declarations keeps a judge from
  editing what it judges (see [`adapters/`](adapters/README.md) for which hosts
  do). The mutation guard still blocks merge, close, force-push, and tracker
  writes for every caller.
- **Discovery checks shape, readiness, and baselines before grooming.** Stage 0
  splits each credible direction into deterministic steps (plain code or
  existing tools) and judgment steps before recommending one, checks external
  build-readiness prerequisites (stopping at `Not ready` when unaccepted gaps
  remain), and records `## Baseline` and `## Readiness` in the one-pager.
- **Readiness names an owner, cutover plan, and baselines.** Release readiness
  carries discovery baselines into its watch list, names an operational owner
  with unilateral rollback authority without a meeting (or marks it to be
  confirmed for a person), and states in-flight cutover handling for stateful
  or one-way changes. Post-merge verification carries those baselines into its
  Signals `Before` column and supports optional dark-launch verification on one
  rubric without acting on dark-launch outputs.
- **Retro teaches the engineering journey.** It writes a chronological
  postmortem covering the problem, attempted models, counterexamples, design
  evolution, final invariants, DSA complexity, and system-design trade-offs. It
  does not invent algorithmic depth when the change had none. It also shows
  where the tokens went, measured when the run recorded usage and otherwise by
  cost drivers such as review rounds, repairs, and packet size, alongside
  read-only cross-run cost and drift trends (`cost-review.ts trends`), and lists
  savings to consider. When the host can export the run's session
  transcripts, it also shows where each session's tool output went: file
  reads, re-reads, test and command output, and host tool listings. A saving
  never removes or weakens a gate or a review. It also surfaces durable rulings
  from grooming `decisions.md` and acknowledged `needs-validation` entries as
  proposal or ticket text for `openspec/specs/`, ADRs, or runbooks, without
  editing repository documentation during retro.

## Artifacts

All live state belongs to the target repository and is gitignored:

| Path | Holds |
|------|-------|
| `.delivery/runs/` | Run ledgers, frozen run contracts, discovery evidence, and engineering postmortems |
| `.delivery/workers/<run>/<key>.md` | Isolated worker journals reconciled by the coordinator after a parallel wave |
| `.delivery/zones` | Optional owner-drawn red and yellow risk zones |
| `.delivery/sandbox.json`, `.delivery/worktree-files.json` | Optional operator-confirmed worker sandbox and the untracked files copied into each worker's worktree |
| `.delivery/routing/` | Advertised model inventory, task profiles, shadow decisions, outcomes, usage capture, per-run scorecards, comparison report, evaluation corpus |
| `.delivery/candidates/`, `.delivery/versions/` | Improvement candidates, generated paired evidence, and rollback copies |
| `.review/<change>/` | Gate commands, append-only gate results, diffs, verdicts |
| `.review/<change-id>/<head-sha>/` | Review brief, max-pass findings, and draft notes |
| `.review/mr-<iid>/<head-sha>/` | Code review lens reports, `lens-coverage.json`, focused-pass reports, and the adjudication packet |
| `.review/mr-<iid>/rejected.json` | Candidates the review disproved, for that merge request only |

Review artifacts are keyed by the reviewed head, so `/mr-review` can run in a
fresh session after `/code-review-max`. A new head always needs a new max pass.

## Layout

```text
docs/                      # operator guides (start at docs/README.md)
skills/                    # generic skills any capable host can load
skills/<name>/reference/   # detail a skill reads only when its pointer's case applies
skills/delivery/SDLC-CONSTITUTION.md  # policy kernel loaded by every stage
factory/                   # gate scripts and subagent prompts
factory/model-catalogue.json  # capability tiers to exact advertised models
adapters/                  # optional runtime integrations and compatibility
providers/                 # optional forge, work-item, review, and spec tools
```

Self-improvement (`/delivery improve`) edits `skills/delivery` only, after
approval. Factory changes are ordinary commits in this repository.

## Tests

See [`CONTRIBUTING.md`](CONTRIBUTING.md).

```bash
cd factory
bun install --frozen-lockfile
bun run check
bun run test
```
