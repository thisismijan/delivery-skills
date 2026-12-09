# Proposal

## Why

`release-readiness.md` asks for a watch list and a rollback procedure, and
`post-merge-verify.md` compares signals before and after deploy. Neither names
who may trigger rollback without a meeting, how in-flight work is handled
across a cutover, or where the "before" numbers come from. Discovery can record
baseline metrics, but nothing carries them to the watch list or the Signals
table. High-risk or non-deterministic behaviour also has no way to be checked
against live behaviour before exposure widens.

## What Changes

- Readiness Step 1 reads the discovery one-pager's `## Baseline` metrics when
  the ledger links one.
- Readiness Step 5 carries those baselines onto the watch list, marks signals
  with none as "pre-deploy baseline to record before rollout", and adds an
  **Operational owner** (monitors the release, owns runbooks, holds unilateral
  rollback authority) and an **In-flight cutover** plan for stateful or one-way
  changes.
- Readiness Step 7's brief template gains `Operational owner` and `In-flight
  cutover` sections and a `Baseline` column in `Watch after deploy`.
- Post-merge verify Step 2 carries the baseline into the `Before` column of the
  Signals table, recording unread signals as unread.
- Post-merge verify gains an optional dark-launch verification step: run the
  new behaviour alongside live processing without acting on its outputs, grade
  both on one rubric, and state the evidence required to widen exposure or
  reduce human review.
- Contract tests pin each of these in `delivery-specs.test.ts`.

## Capabilities

### Modified Capabilities

- `release-readiness`: the brief names an operational owner and cutover
  handling, the watch list carries discovery baselines, and post-merge
  verification can compare a dark launch before exposure widens.

## Impact

`skills/delivery/workflows/release-readiness.md` (Steps 1, 5, 7 only),
`skills/delivery/workflows/post-merge-verify.md`,
`skills/delivery/checks/delivery-specs.test.ts`. Readiness Steps 2 and 3,
`factory/scripts/shadow-route.ts`, and every gate are unchanged. Nothing rolls
back, deploys, or toggles a flag automatically.
