# Why a script skips the assessor or the analyst

Read this at step 2 or step 4 when you need to know why `skipAssessor` or `skipAnalyst` came out as it did, for example to explain it to the operator. The script's answer still decides.

## Ticket assessor (step 2)

Unmerged recorded blockers skip the assessor even when the body is otherwise
valid. When `blockedBy` is non-empty, pass blocker merge evidence to
`ticket-structure.ts`:

- **Coordinator or single-step run:** pass the reconciled run ledger (whose
  `## Keys` rows mark merged blockers `[merged !N]`, `[verified !N]`, or
  `[retro done]`).
- **Isolated worker (`DELIVERY_WORKER_JOURNAL` set):** never pass the run
  ledger or the worker's own journal (`ticket-structure.ts` refuses both).
  Before dispatching a key with merged blockers, the coordinator runs
  `bun "${FACTORY_ROOT}/scripts/blocker-status.ts" extract <run-ledger> <blocker-ref...> > <state-root>/workers/<run-id>/<KEY>.blockers.md`
  and names that file in the brief's CONTEXT. The worker passes that file.
- **Blocker outside the run ledger:** read the blocker's change through
  `forge-provider.ts read` and save `{ "<blocker-ref>": <ForgeChange> }` to
  `<reviewDir>/blocker-changes.json`, then pass that file. Only
  `state: "merged"` clears a blocker.

Once every recorded blocker is proven merged (or `blockedBy` is empty), a
complete ticket with no question mark in Context, User stories, What to build,
or Acceptance criteria copies a scripted good verdict. A size warning skips the
assessor as too large. A question still uses the assessor. A question mark in a
URL, inline code, or optional syntax does not count.

## Feasibility analyst (step 4)

A complete ticket with no question mark
and no named authentication, authorization, secrets, credentials,
OAuth, OIDC, JWT, data, schema, or database migration, or cryptography, TLS,
PKI, X.509, KMS, cipher, encryption, key exchange, or post-quantum copies a
scripted feasible verdict at medium complexity. A question still uses the
analyst. A question mark in a URL, inline code, or optional syntax does not
count.

A ticket that names one of those terms copies a scripted `needs_human`
verdict, unless the Approvals file holds an approach confirmation for its exact
key: then it copies a feasible verdict at high complexity that carries the
confirmed approach (`bounced-tickets.md`, Approach confirmation).

## Feasibility dispatch

Read this at step 4 when `skipAnalyst` is false.

First look for the grooming explorer report behind this work item:

```
bun "${FACTORY_ROOT}/scripts/explorer-context.ts" find "<repoRoot>" "<reviewDir>/work-item.json" \
  > "<reviewDir>/explorer-context.json"
```

Non-zero exit → **stop and escalate**. It finds the one grooming folder whose
draft has this work item's exact title, and says whether the report is stale
and which files changed since its recorded head. Then resolve `standard` and
dispatch the `feasibility-analyst` subagent with that exact available model
against the codebase for this ticket, giving it `explorer-context.json` and,
when it names one, the report as its starting map. Never give the report to the explain-back reader or the readiness reviewer. Persist its single JSON
`FeasibilityVerdict` to `<reviewDir>/feasibility.json`.
