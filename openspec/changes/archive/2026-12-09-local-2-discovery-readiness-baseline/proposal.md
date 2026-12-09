# Proposal

## Why

Stage 0 discovery validates the hypothesis, prior work, direction, and size of an
idea. It does not check whether the work can start, and it does not record where
the process stands today. Teams lose time in two ways: they build an agent
workflow for steps that plain code could do, and they start building before
credentials, a production-mirror test environment, data access, a business
owner, or a security review path exist. Without a pre-change baseline, nobody
can later show that the change helped.

## What Changes

- Step 4 of `discovery.md` adds a solution-shape check. Each direction is split
  into deterministic steps and judgment steps before one is recommended.
- A new step 5a checks external build readiness: systems and credentials, a
  production-mirror test environment, live or snapshot data, a named business DRI
  and SME review time, and a security and compliance review path that starts in
  parallel. Gaps are recorded under `## Readiness`.
- A `Not ready` terminal stop names each missing prerequisite and points to
  `/delivery discover <ledger id>` for when they are met.
- The one-pager template gains `## Baseline` and `## Readiness` sections.
- Contract tests in `delivery-specs.test.ts` pin all of the above.

## Capabilities

### New Capabilities

- `discovery-readiness`: discovery separates deterministic from judgment work,
  checks external build readiness, and records a baseline.

## Impact

`skills/delivery/workflows/discovery.md` and
`skills/delivery/checks/delivery-specs.test.ts`. No change to `doctor.ts`, any
`SKILL.md`, or other workflows. Discovery does not probe external systems; it
records what the operator and the repo can show.
