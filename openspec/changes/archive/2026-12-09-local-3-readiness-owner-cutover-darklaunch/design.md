# Design

## Context

See proposal.md. Readiness already builds a watch list and rollback plan, and
post-merge verify already compares before and after. This change adds named
ownership, cutover handling, baseline flow, and a dark-launch path as workflow
wording pinned by contract tests. No script changes.

## Goals / Non-Goals

**Goals:** a named owner with unilateral rollback authority; an explicit
in-flight cutover plan for stateful or one-way changes; discovery baselines
flowing from the one-pager to the watch list to the Signals table; an optional
dark-launch verification that never acts on its outputs.

**Non-Goals:** executing rollbacks, deploys, or flag changes; changing
`shadow-route.ts` model routing; editing readiness Step 2 or Step 3; new
NO-GO gates.

## Decisions

- **Baseline source and honesty:** Step 1 reads `## Baseline` from the linked
  discovery one-pager. A signal with no baseline is marked "pre-deploy baseline
  to record before rollout" rather than given a guessed number. Post-merge
  verify records an unreadable `Before` as unread, never healthy.
- **Owner is named, not invented:** the owner comes from the repo's runbooks or
  the operator. If absent the brief says "owner to confirm" and lists it as a
  step only a person can do. This is advice in the brief, not a new NO-GO.
- **Cutover only when it matters:** the section appears for stateful or one-way
  changes and is omitted otherwise, matching the brief's rule to leave out empty
  sections.
- **Dark launch vocabulary:** "dark launch" names running new behaviour beside
  live processing. The phrase "shadow mode" is avoided so it does not collide
  with `shadow-route.ts`, which routes work between models.
- **Dark launch is a recommendation:** the stage compares outputs on one rubric
  and states the evidence needed to widen exposure or reduce human review. The
  operator acts. The existing `Never` rules stay, and a new one forbids acting
  on dark-launch outputs.
- **Test seam:** workflow-contract assertions in `delivery-specs.test.ts`,
  including a negative check that the dark-launch wording avoids shadow routing
  vocabulary.

## Risks / Trade-offs

- [Parallel edits to `release-readiness.md`] -> This change touches only Steps
  1, 5, and 7; Steps 2 and 3 belong to another change.
- [Baseline absent because discovery recorded none] -> The watch list says to
  record one before rollout instead of failing.
