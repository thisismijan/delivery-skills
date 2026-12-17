# Delivery ledger

The run ledger is the conductor's durable memory across sessions, worktrees, and
people. Every stage reads it before acting and writes it before handing back.

## Location and identity

- Live state lives in `<target repo>/.delivery/runs/` (gitignored; override only
  with `DELIVERY_STATE_ROOT`). `packets/<run-id>.md` holds each run's resume
  packet (a derived copy; the ledger stays source of truth). See
  `reference/ledger-extensions.md` for `candidates/` and `versions/`.
- One file per run, named after its first stable id (epic key, lone ticket key,
  or `discover-<yyyy-mm-dd>-<slug>`). Add later ids to `Ids:`; never rename.
- Find a run's ledger with `rg -l '^Ids:.*\bABC-1234\b' <target repo>/.delivery/runs/`.
  Multiple matches are a terminal stop: name them and ask which is live.

## Format

```markdown
# <one-line destination>

Ids: <EPIC-or-first-id>[, <more ids>]
Target repo: <path or remote URL>
Created: <yyyy-mm-dd>
Generation: <non-negative integer>
Discovery: <link to the discovery one-pager, if any>
Run contract: <relative path> (sha256:<hex>)

## Keys

| Key | Title | Stage | MR | Blocked by | Status |
|-----|-------|-------|----|------------|--------|

## Verdicts

| Date | MR | Kind | Head | Base | Patch-id | Verdict | By | Host | Model |
|------|----|------|------|------|----------|---------|----|------|-------|

## Decisions

- <yyyy-mm-dd> <key or "run"> — <decision> — <why> — <evidence link> [host=<host> model=<model>]

## Approvals

- <yyyy-mm-ddThh:mm:ssZ> <scope> — <what was approved> — <who> — "<operator's words>"

## Stops

- <yyyy-mm-ddThh:mm:ssZ> <key> <stage> — <terminal stop reason> — <next command>

## Lessons

- <yyyy-mm-dd> <class> — <occurrences> — <proposal> — accepted | rejected | backlog
```

## Verdict kinds

| Kind | Written by | Verdict values |
|------|------------|----------------|
| `review` | Conductor, after Stage 3 | `ready`, `not-ready` |
| `readiness` | Stage 4 | `go`, `no-go` |
| `verify` | Stage 5 | `verified`, `regressed`, `inconclusive` |

`verify` records the deployed commit in Head and leaves Base and Patch-id empty.

## Write rules

- **Keys** is current state (update in place; MR holds `!<iid>` or empty).
- **Verdicts, Decisions, Approvals, Stops, Lessons** are append-only; supersede
  by appending, never editing or deleting. Link artifacts; never copy them or
  secrets in.
- Dates are UTC `yyyy-mm-dd`; full SHAs and patch-ids only. **Stops** and
  **Approvals** lines start with `- yyyy-mm-ddThh:mm:ssZ` (single line; writer
  rejects missing timestamps or mutated older lines).
- Every write uses durable compare-and-swap on `Generation` (missing counts as
  0); never edit the ledger file directly. A concurrency conflict is a terminal
  stop, never last-writer-wins:
  - Write: `bun "${FACTORY_ROOT}/scripts/ledger-store.ts" <root> <id> <expected-generation|-1> <input.md>`
  - Recover stale lock: `bun "${FACTORY_ROOT}/scripts/ledger-store.ts" recover <root> <id>`
- For optional `Host`/`Model` attribution (`append-verdict`, `append-decision`)
  and lock-recovery ownership rules, read `reference/ledger-extensions.md`.

### Parallel worker journals

A worker writes its journal at every step boundary and immediately before and
after any long command; each write is its heartbeat. A worker must not search for or
mutate the run ledger. For coordinator reconciliation, idle/finished handling,
and kept-worktree logging, read **Parallel worker journals** in
`reference/ledger-extensions.md`.

## Reconciling with real state

Before acting on an open ledger:

1. Read each MR's state; `merged` or `closed` wins over the ledger (update Keys
   and append `reconciled: <old status> → <new status>`).
2. For keys without an MR, read tracker status without modifying it and record
   disagreements.
3. Default-branch movement alone does not void a verdict; check freshness via
   **Verdict freshness** in `reference/ledger-extensions.md`.

## Approvals

Only ledger-recorded Approvals count; chat history never does.

- Scope is exact (key, MR iid, or MR iid at head SHA) and quotes the operator's
  exact affirmative words ("looks fine" is not approval). Accepted risk is
  scoped to MR iid + head SHA.
- `continuous-delivery: yes` is scoped to one run from `/delivery auto` or
  explicit approval of the final groomed plan. It authorizes routine progression,
  isolated fan-out, review-note publication, archive, verification, retro, and
  improvement preparation — never merge, risk acceptance, gate overrides,
  tracker transitions, or candidate installation/rollback. That approval freezes
  `.delivery/runs/<id>.run-contract.json` against `SDLC-CONSTITUTION.md`; a
  mismatch is a terminal stop.
- For `acknowledged needs-validation`, `approach confirmed`, and `/delivery
  improve apply` templates, read **Rare approval templates** in
  `reference/ledger-extensions.md`.

## Verdict freshness

A verdict holds only while the change's patch-id is unchanged. Read **Verdict
freshness** in `reference/ledger-extensions.md` to compute and compare it.

## Status tags

| Tag | Set by | Meaning |
|-----|--------|---------|
| `[discovering]` | Stage 0 | Discovery open; no tickets yet |
| `[discovered]` | Stage 0 | One-pager approved; ready for groom |
| `[triage: needs-info]` | Intake | Waiting on reporter; questions in ledger |
| `[triage: ready]` | Intake | Reproduced and briefed; ready for draft |
| `[triage: wont-fix]` | Intake | Recommended not to fix; reason in Decisions |
| `[triage: duplicate <KEY>]` | Intake | Duplicate of another key |
| `[groomed]` | Stage 1 | Ticket exists with blocking edges |
| `[drafted]` | Stage 2 | OpenSpec change exists |
| `[executing]` | Stage 2 | Factory run dispatched |
| `[reviewed-blocked !N]` | Stage 3 | Review found blockers at recorded head |
| `[addressed !N]` | Stage 3, address-comments | Comments addressed; dual review not yet passed |
| `[ready !N]` | Stage 3 | Review passed at recorded head |
| `[go !N]` | Stage 4 | Readiness GO at recorded head |
| `[no-go !N]` | Stage 4 | Readiness NO-GO; blockers in brief |
| `[merged !N]` | Reconcile | MR is merged |
| `[verified !N]` | Stage 5 | Deployed change proven live |
| `[regressed !N]` | Stage 5 | Deployed change regressed; brief in ledger |
| `[retro done]` | Stage 6 | Lessons recorded |
| `[stopped: <reason>]` | Any | Terminal stop; reason and next command in Stops |
| `[waiting: <what>]` | Auto | Waiting on pipeline, deploy, or person; resume `/delivery auto <KEY>` |
| `[paused: budget]` | Auto / budget gate | Spend reached soft/hard ceiling; resume via Approvals. Not a terminal stop |

## Writes the conductor owns

Stages 1–3 predate the ledger, so the conductor writes for them with
`scripts/ledger-store.ts <root> <id> <expected-generation|-1> <input.md>` (and
`scripts/ledger-store.ts recover <root> <id>` on stale locks) using only the
tags above. A concurrency conflict is a terminal stop.

With `DELIVERY_WORKER_JOURNAL` set, write only that worker journal; the parent
coordinator is the sole run-ledger writer. A worker never writes
`acknowledged needs-validation` and never reads the run ledger for the
needs-validation gate: it reports open items, the coordinator records the
operator's words, and never copies a line with that phrase out of a worker
journal.

- **After groom**: Keys rows `[groomed]` with blockers; add epic key to `Ids:`.
- **After draft**: `[drafted]`.
- **After execute starts**: `[executing]` and MR iid once known (re-attach open
  MR on resume). An interrupted execute with no owner and no MR resumes under
  `continuous-delivery: yes`; single-step writes Stops with `/delivery execute <KEY>`.
- **After review**: run `scripts/stage3-readiness.ts <iid> <head> <max-pass|-> <approach-pass|->`.
  Set `[ready !N]`, undraft, and append a `review` verdict row only when it
  returns ready; otherwise `[reviewed-blocked !N]` and keep MR draft.
- **After address comments**: `[addressed !N]`, keep MR draft (holdout never
  writes a ready review row).
- **After archive**: Decision `archived <change-name>`.
- **Every terminal stop**: Stops line with next command and `[stopped: <reason>]`.
