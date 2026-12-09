# Design

## Decisions

- **Solution-shape check lives in Step 4.** The deterministic-versus-judgment
  split changes which direction wins, so it must run before the recommendation.
  It is a new numbered item inside the existing step, so Step 4 still runs only
  when more than one direction is credible.
- **Readiness is its own step, 5a, after the size check and before the
  one-pager.** It applies whether or not a map was needed, and it must finish
  before the one-pager is written so `## Readiness` can hold the result. The
  `5a` number keeps steps 6 onward stable for links and tests.
- **Readiness is recorded, not probed.** Discovery reads the repo, tracker, and
  docs, and asks the operator for what only they know. Automated remote probing
  of external systems is out of scope. `doctor.ts` keeps its local runtime
  checks.
- **`Not ready` is a terminal stop, not a checkpoint failure.** It names each
  missing prerequisite and resumes with `/delivery discover <ledger id>`, which
  already resumes from the first step that is not done. The operator can accept a
  gap as a recorded risk instead of stopping.
- **Baseline allows an explicit gap.** A missing baseline is recorded with who
  can supply it, so it is never silently skipped.
- **Vendor-neutral wording.** The prose names capabilities, not products, so
  `generic-boundary.test.ts` passes.

## Risks

- A longer discovery flow. Mitigation: 5a is a short checklist with three states
  per item, and the operator is asked only for facts the repo cannot show.
