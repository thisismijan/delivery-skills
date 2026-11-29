# Design

## Context

See proposal.md. Papercuts and retro already exist. This change adds mid-run
sampling and a light after-friction ask.

## Goals / Non-Goals

**Goals:** Sample failed/expensive journals into papercuts or Lessons seeds;
ask once about environment ease after friction; optional one-line recurring
offer; never install the live skill.

**Non-Goals:** Wiki product; changing improve approval; heavy decision brief;
marketplace.

## Decisions

- **Sampler script:** `factory/scripts/sample-worker-journals.ts sample
  <repo-root> <run-id> [--limit N]` lists worker journals under
  `<state-root>/workers/<run-id>/`, ranks failed (non-zero exit markers or
  status failed) then expensive (largest size / oldest idle), and for each
  selected journal may call `papercut.ts file` or append a Lessons candidate
  line via a dry structured suggestion printed as JSON. Default sample up to
  one fifth of journals, minimum one when any failed exists, failures first.
- **Never install:** sampler and ask paths never call improve apply.
- **After-friction ask:** After papercut file or failed-worker relay in auto
  and allowlisted workflows, one sentence: ask what would have made that
  easier; offer only constrained interfaces, data sources, or fixing the
  convention (causes not workarounds). Not the decision brief.
- **Recurring offer:** When the same stage verb plainly repeats in the ledger
  Decisions, one optional sentence if the host can schedule; skippable.
- **Test seams:** unit tests for ranking/selection; workflow-contract wording
  for ask and never-install; negative assert no improve-apply call site from
  sampling alone.

## Risks / Trade-offs

- [Noise from sampling] → Cap sample size; prefer failures; severity friction
  by default.
- [Ask fatigue] → Exactly once per papercut/failed relay event.

## Migration Plan

Land script + tests, then workflow wording, then docs if commands change.

## Open Questions

None.
