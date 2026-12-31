# Entry details

Read **Natural-language entries** and **Workspace resolution** before the
Phase 0 table, and again for each reply to a `clarify`. Read the rest when Phase
0 has chosen an entry other than Auto, Help, Doctor, or Initialize, and before
you run `next-action.ts`.

## Routing checks

Resolve the repository first (**Workspace resolution**, below): the first check
reads the work item's type from the repository's tracker. Then two routing
checks before you start a bare-key or prose entry:

- **A bare key whose work item type is Bug** and that has no reproduction on
  it: recommend the intake on-ramp and ask once. The default is intake.
- **Prose that names no destination** (no user, outcome, or done condition you
  can state in one sentence): recommend `discover` and ask once. The default is
  Stage 1, because groom grills anyway.

## Natural-language entries

Run `bun "${FACTORY_ROOT}/scripts/entry-route.ts" "<args>"` before the Phase 0
table. It prints one JSON object, and its `route` decides what happens next:

| `route` | Exit | Do |
|---------|------|----|
| `canonical` | 0 | The arguments already match a Phase 0 row. Use them unchanged. |
| `natural` | 0 | Use its `args` as the arguments. They match a Phase 0 row, so `next-action.ts` and every stop rule apply as for the slash command. |
| `clarify` | 3 | Ask its `question`, show its `options`, and end the turn. Never pick an option yourself. |
| `prose` | 0 | Handle the text as Phase 0 says for prose. |

Any other exit code, or output that is not one JSON object with a `route`
above, stops the entry. Say so and never go on to the full-epic entry.

Plain language maps only onto `status [KEY]`, `sessions [all]`, `help`,
`doctor` (readiness diagnosis of the installed runtime), `review <iid> [KEY]`,
and `ship <iid>` (release readiness of a change). A level word is carried over.
It never maps onto a stage that changes work (build, discover, triage, groom,
draft, execute, address, archive, retro, improve, auto, init, verify) or onto
merge, land, or close. Typing the slash verb is the approval for those stages, so a request that names
one with a key or change number returns a `clarify` that gives the command to
type.

The script fails closed. Short text is a `clarify` when it names two entries,
lacks a key or change number the entry needs, carries one the entry does not
take, holds a word outside the entry's vocabulary, or could mean either
installed-runtime or release readiness. Short text with no entry word is also a
`clarify` when it holds a key or change number or asks a question. Long or
multi-line text, and short text with no such signal, is `prose`, so an idea
still starts the full-epic entry. The `options` are commands, never numbers,
and may include `groom <text>` when the text may be an idea. Run a reply to a
`clarify` through the same script. When it comes back `prose`, such as "yes",
show the same question and options again and end the turn. That reply never
starts an entry.

## Workspace resolution

Run `bun "${FACTORY_ROOT}/scripts/workspace-repos.ts" discover "$PWD"` before
any repository-scoped check, including the Routing checks. Every entry needs it
except Help. It prints one JSON object:

| `state` | Exit | Do |
|---------|------|----|
| `repo` | 0 | Use `repoRoot` as `<repo-root>`. Ask nothing. |
| `choose` | 3 | Show the `question` as written, ask once, and end the turn. Even one candidate needs the answer. |
| `none` | 3 | Show the `question`, which asks for the path of an existing local repository. Delivery never clones. |
| `stop` | 1 | Stop and say the `reason`. |

Any other exit code, or output that is not one JSON object, also stops the
entry. Run no repository-scoped check.

After the answer, run
`bun "${FACTORY_ROOT}/scripts/workspace-repos.ts" resolve "$PWD" "<answer>" <listId>`
with the `listId` from the discovery output. The operator may answer with a
number, a candidate name, or a path (a leading `~` is the home directory), and
a path wins even when the session directory is inside a repository. A number is
valid only with the `listId` of the list the operator saw, so an answer that
arrives after the workspace changed stops. `repo` prints `repoRoot`. `stop`
ends the run with its `reason`, and you ask nothing more. The reply goes to
`resolve`, never to entry detection. After `repo`, run the original arguments
again through **Natural-language entries** and Phase 0, in `<repoRoot>`.

Ask once per session: keep `repoRoot` and never ask again. The answer selects
the repository only. Each mutating stage keeps its own confirmation. Run every
later command, and every stage command you invoke, with `<repoRoot>` as its
working directory (`cd <repoRoot> &&` when the host does not keep the directory
between calls), and name `<repoRoot>` in each stage dispatch. A host that
cannot do that stops and says so. It never runs a stage against the workspace
folder.

## Next-action context

Pass `-` to `next-action.ts` when there is no ledger. The context records
execute-recovery evidence, continuous authorization, blocker state, NO-GO
classification, and remaining run keys. Missing context fails closed for a
guarded transition. An empty `blockedBy` list is already satisfied: pass
`"blockersMerged": true` when the ticket records no blockers, or after every
recorded blocker has merged. Pass `false` while any recorded blocker remains.

## Executing recovery

When the reconciled status is `[executing]`, recover before selecting from the
table. Pass the owner, matching or conflicting merge request, and whether
branch, gate, or dirty-worktree evidence can be attributed. A matching open
merge request records the iid and proceeds to review. No active owner and no
merge request is an interrupted stop. A single-step run offers
`/delivery execute <KEY>` because typing execute is its approval to build. A
run with recorded `continuous-delivery: yes` resumes execute directly without
another approval. A live owner with no merge request waits. Evidence that
cannot be attributed escalates; never discard it and never guess.

## Single steps

Each runs one step, writes the ledger, and ends with one line:
`Next: /delivery <verb> <arg>`, taken from `reference/next-step-table.md` for
the key's new status.

| Verb | Follow | Invoke |
|------|--------|--------|
| `groom <idea>` | `epic-to-backlog.md`, groom only. Do not continue to draft | `/groom <idea>` |
| `draft <KEY>` | `ticket-to-mr.md`, draft only | `/draft <KEY>` |
| `execute <KEY>` | `ticket-to-mr.md`, execute only. Typing this verb is the approval to build | `/execute <KEY>` |
| `review <iid> [KEY]` | `mr-review-to-ready.md`, then record the review verdict | `/code-review-max !<iid>`, then `/mr-review <iid>` with its findings in this conversation, or from the verified on-disk `.review/mr-<iid>/<full-head-sha>/max.md`, through the review provider |
| `address <KEY>` | `mr-review-to-ready.md`, address-comments only | `/address-comments <KEY>` |
| `archive <KEY or change-name>` | Archive, below | `/openspec-archive <change-name>` |
| `improve [KEY or all]` | `improve.md`, prepare only; never edits the live skill | Build an isolated candidate, evaluate it, then show the approval checkpoint |
| `improve status` | `improve.md`, status only | List immutable candidates and rollback versions |
| `improve apply\|reject <candidate>` | `improve.md`, exact candidate decision | Apply only on the explicit `apply` command; reject changes no managed file |
| `improve rollback <version>` | `improve.md`, exact version decision | Snapshot current state, then restore only the approved version |

**Archive.** Resolve a key to its change with
`factory/scripts/find-change.ts <KEY> openspec/changes`. Exactly one match is required;
none or several is a terminal stop that names what was found. Its MR must be
merged; otherwise stop: "!<iid> is not merged; archive after the merge". Typing
this verb is the operator's yes. If the archive leaves changes in the working
tree, say they need committing; do not commit them.

## Entry 0 — Discovery

1. Follow `discovery.md`. It ends with a one-page brief the operator approves
   with an explicit yes. "Sounds good" is not a yes.
2. The approved brief is the Stage 1 argument. Continue in this session: groom
   needs the discovery as a primary source, not a summary.

## Entry I — Bug intake

1. Follow `intake.md`. It ends with a recommended state (`ready`,
   `needs-info`, `wont-fix`, or `duplicate <KEY>`) and, for `ready`, a brief.
2. On `ready`, once the brief is on the ticket, continue with Entry B for the
   same key. Every tracker change the recommendation implies is left to the
   operator.

## Entry A — Full epic

1. Read and follow `epic-to-backlog.md` with the idea/file/text argument.
   Invoke `/groom …` as that workflow specifies; honor its grilling
   and final plan approval. That approval starts continuous mode for this run;
   record it and continue without another stage checkbox. Prefer **max
   parallelism** and **small-context atomic
   slices** (at most ~25% of a context window for the complete ticket,
   including tests and review; blockers only when real - see that workflow).
2. Compute the **ready-now** set (blocked-by empty / already merged). If more
   than one key, follow auto's isolated-worktree fan-out and start at most
   `maxParallelWorktrees` keys concurrently (from `scripts/config.ts`, default
   4). Do not ask whether to use serial execution. If isolated
   mutating dispatch is unavailable, stop with the capability remedy and
   runnable fan-out commands rather than silently executing the wave in
   sequence.
3. True blockers only: run those serially (ticket-to-mr → review → release
   readiness → land once approved and green, or a human **merge** outside
   auto), then fan out whatever they unblock.
4. Further waves when the operator reports merges/skips. Update the ledger
   first, then recompute ready-now from it.
5. Epic-level closing brief when done: keys, MR iids/merges, stops, archive
   status, retro, and any prepared improvement candidate. Humans own approval,
   any merge outside the land gate, work-item closing, risk acceptance, and
   candidate installation.

## Entry B — Resume

1. Reconcile the ledger as Phase 1 says. When the status is `[executing]`,
   recover the owner, the merge request, and branch, gate, or dirty-worktree
   evidence before selecting. Select the next action with
   `scripts/next-action.ts <args> <status|-> [context.json]` (`-` when there is
   no ledger). The context must carry recovery and guarded-transition evidence.
2. If it stops, tell the operator why and do not write the ledger. An
   interrupted execute with no active owner and no merge request resumes
   automatically when the ledger records `continuous-delivery: yes`.
   Otherwise it offers `/delivery execute <KEY>` and does not run execute in
   this resume step; typing execute remains the single-step approval to build.
3. If `[executing]` has a matching open merge request, record the iid and
   proceed to review as the selected step.
4. If it returns a wait, end the turn. If it escalates because evidence
   cannot be attributed, stop; never discard that evidence and never guess.
5. If it returns a step, run only that selected step as the matching Single
   steps row (or auto, when that is the selected verb). Then print Next from
   `reference/next-step-table.md` for the new status.
6. On terminal factory stop: record it in the ledger, brief, and end. No
   same-session poll/retry.

## Entry C — Review only

1. Follow `mr-review-to-ready.md` for the iid (and work-item key if provided), then
   record the review verdict.
2. If it ends ready, follow `release-readiness.md`.

## Entry D — Release readiness

1. Follow `release-readiness.md` for the iid. It ends with a GO or NO-GO brief.
   A GO always carries a rollback plan. The human merges; only `auto` lands.

## Entry W — Walkthrough

1. Follow `walkthrough.md` for the iid. It asks the operator a few questions
   about the change, one at a time, and records how each went under
   `.review/`. It is opt-in and never a gate: it changes no verdict, no
   ticket, and no ledger entry.

## Entry E — Post-merge verify

1. Follow `post-merge-verify.md` for the iid once the operator reports it
   merged and deployed. A regression becomes a recommended intake for a new
   bug, not a fix in this session.

## Entry F — Retro

1. Follow `retro.md` for the key or epic. It writes an evidence-backed
   engineering postmortem under `.delivery/runs/`, teaching the problem,
   attempts, counterexamples, design evolution, DSA choices, system-design
   trade-offs, complexity, and reusable lessons. It separately proposes changes
   to the environment and applies none of them.
2. An accepted proposal targeting this delivery skill becomes input to
   `/delivery improve <KEY>` in a later step. Every other accepted proposal
   becomes its own ticket or MR through the normal process.

## Entry G — Improve

1. Follow `improve.md` exactly.
2. Preparation and evaluation happen only under `candidates/`; the live skill
   remains unchanged while the approval question is open.
3. `apply` and `rollback` are the only mutating forms. The command itself is
   approval for that exact candidate or version; record it before mutation.
4. After a successful install or rollback, stop and require a new chat. Never
   continue the current run under instructions loaded before the change.

## Entry S — Status

Read-only. Read the ledger and the real state, then report in this order. Use
short sentences. Add no intro and no closing remark.

1. **Decisions needed now.** List first every decision waiting on the operator:
   the options and what happens if nobody answers. Show no recommendation
   before they choose. A decision is a pending operator approval, an open
   needs-validation item, or a stop. Give the exact command that unblocks each
   one. Write "none" when nothing waits.
2. **Verified state.** Every key with its status tag and merge request ref,
   with the green or open verdict from the ledger and the real state. Add every
   kept worker worktree that still exists, with the reasons recorded when it
   was kept.
3. **Next actions.** One command for each open key, from
   `reference/next-step-table.md`. Then say where the run's resume packet is.
   Run `bun "${FACTORY_ROOT}/scripts/resume-packet.ts" where <repo-root> <run-id>`,
   report the path it prints, and say that no packet has been written yet when
   it reports `"exists":false`. This mode writes nothing.

## Entry — Sessions

Read-only. Writes nothing to the ledger, tracker, or forge. Run:

```
bun "${FACTORY_ROOT}/scripts/sessions.ts" inspect "<repoRoot>" [arg]
```

Pass `all` (or `--all`) when the operator asks for completed runs as well, or a
run id or work-item key to narrow the view. Report the script's output: active
runs, parallel worker state, spawned subagents grouped by SDLC stage, exact
models used, host-reported token and cost counts (labelled `not measured` when
unavailable; never estimate tokens), wall time, spend totals, and avoided
workers.

## Entry — Monitor

Read-only. Does not require `/delivery init`, a confirmed work-item provider,
a run ledger, or an enforced mutation guard. Never mutates `.delivery/runs/`,
`.delivery/workers/`, or `.delivery/packets/`.

Accepts an optional `--port <port>` integer from `1024` to `65535` (default
`4319`). Rejects any non-numeric, privileged, or out-of-range port, and rejects
any `--host` flag so the server stays bound strictly to `127.0.0.1` loopback.
Validate the arguments with `scripts/next-action.ts`, then start or print the
loopback server command:

```
bun "${FACTORY_ROOT}/scripts/monitor-server.ts" "<repoRoot>" --port <port>
```

## Entry — Quick

Follow `workflows/quick.md`. Requires an enforced `mutation.guard` checked via
`delivery step quick` (`scripts/step-gate.ts`) and a resolved frontier model for
independent holdout review; does not require a frozen epic contract or work-item
init. Keeps characterization, red/green/lint/typecheck, `scripts/bar-guard.ts`
(`--no-exemptions`), and independent holdout review intact, and runs
`scripts/quick-gate.ts check` before holdout/publish so sensitive surfaces,
`oneWay` signals, red zones, `loweredBar` hits, or oversized diffs (`> 6` code
files or `>= 400` changed lines) exit `3` and auto-escalate to full `/delivery`.
Never invokes `forge-provider.ts land` or auto-merges.

## Entry — Debug

Follow `workflows/debug.md`. Read-only-first root-cause investigation that does
not require `/delivery init`, a work-item provider, a run ledger, or an enforced
mutation guard. Captures a verbatim reproduction, ranks up to 3 hypotheses, runs
one discriminating read-only observation per hypothesis, stops after at most 3
disproved hypotheses, and ends with an evidence-backed report plus optional
handoff to `/delivery quick` or `/delivery triage`.

## Entry — Research

Follow `workflows/empirical-research.md`. Read-only pre-commitment research loop
that does not require `/delivery init`, a work-item provider, a run ledger, or
an enforced mutation guard. Grounds in `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`
via `scripts/project-skills.ts discover`, writes a 2-line falsifiable
hypothesis, checks live primary sources or an isolated scratch-directory spike
with `[UNVERIFIED]` tags for unmeasured claims, validates a max-6-line
`SHIP` / `REJECT` / `SPIKE MORE` decision memo via `scripts/project-skills.ts check-memo`,
and emits any 1-line principle or goal patch as proposal text only.

## Entry — Hillclimb

Optional and operator-invoked only: `/delivery hillclimb <target metric>`. Follow `workflows/hillclimb.md`. It is never part of `/delivery auto`, and no stage starts it. It pins the baseline and fixture against `reference/benchmark-checklist.md`, sets a stop condition, changes one lever at a time, re-measures with 5 or more alternating runs, keeps only verified wins, and locks each kept win with a durable test or eval. Needs no `/delivery init`, work-item provider, or run ledger. Never pushes or merges.
