# Proposal

## Why

`ticket-feasibility.ts` writes a `needs_human` verdict for any ticket whose What
to build or Acceptance criteria name authentication, authorization, secrets,
credentials, OAuth, OIDC, JWT, or a data, schema, or database migration.
`draft-route.ts` escalates that verdict, and `/draft` stops. That is the right
first answer, but nothing lets the answer change once a person has confirmed
the approach. MDF-6993 in the modernisation-dark-factory repository stopped this
way on 2026-12-01. The operator then recorded the confirmation in the run
ledger's Approvals, and a fresh `/draft` would still have stopped identically.

## What Changes

- An Approvals line scoped to exactly the work-item key, whose approved text
  contains the phrase `approach confirmed`, with a named person and the
  operator's quoted words, counts as a recorded approach confirmation.
- `ticket-feasibility.ts` takes an optional Approvals file. With a confirmation
  for the ticket's own key, a sensitive ticket gets a `yes` verdict that keeps
  complexity `high` and carries the confirmed approach as its approach sketch,
  so the draft route proceeds. Without one, the verdict is exactly today's.
- An isolated auto worker never reads the run ledger. The coordinator copies the
  key's confirmation lines into `<state-root>/workers/<run-id>/<KEY>.approvals.md`
  with `feasibility-approval.ts extract`, names that file in the brief, and the
  worker passes it. The script refuses the run ledger or the worker's own
  journal as the Approvals file when `DELIVERY_WORKER_JOURNAL` is set.
- The draft skill's feasibility step and its bounced-tickets reference say how
  the confirmation is recorded and passed.

## Capabilities

### Modified Capabilities

- `cost-efficient-routing`: named safety-sensitive work proceeds through the
  scripted feasibility check once a person's approach confirmation for that
  exact key is recorded.

## Impact

`factory/scripts/ticket-feasibility.ts`, new `factory/scripts/feasibility-approval.ts`,
their tests, `skills/draft/SKILL.md`, `skills/draft/reference/bounced-tickets.md`,
`skills/delivery/workflows/delivery-ledger.md`, and `docs/reference.md`. The
sensitive-term patterns, `draft-route.ts`, and every other draft gate are
unchanged. `continuous-delivery: yes`, a plan approval, or an approval for
another key never counts.
