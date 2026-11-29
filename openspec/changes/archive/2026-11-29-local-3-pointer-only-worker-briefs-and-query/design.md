# Design

## Context

LOCAL-2 shipped papercuts, bounded worker returns, bootstrap, and trajectory
checks. Briefs still allow pasted context, and nothing requires reading the
resume packet or accepted Lessons before a dispatch. Matt Pocock's
chief-of-staff skill centres on context pointers and remembering before the
next brief.

## Goals / Non-Goals

**Goals:**

- Fail closed when a worker brief pastes log bodies or omits ruled-out, goal,
  scope, or pointer CONTEXT.
- Make the conductor read the resume packet and accepted Lessons before
  dispatch when those artifacts exist.
- Prove order with contract or trajectory checks.
- Keep workers with `DELIVERY_WORKER_JOURNAL` off the shared ledger.

**Non-Goals:**

- Cross-run wiki pages.
- Changing advisory envelope byte caps.
- Auto-applying improve candidates.
- Asking the operator again for seam approval under continuous delivery.

## Decisions

- **Brief lint script:** `factory/scripts/brief-lint.ts check <brief.md>`
  modelled on `worker-result-bounds.ts` and `skill-quality.ts`. It parses the
  fan-out brief shape (KEY, GOAL, SCOPE, RULED-OUT, CONTEXT, …). CONTEXT may
  only contain paths, URLs, or short pointer labels. Reject CONTEXT that contains: a fenced code block; a line matching common
  log timestamps; or a line that begins with ERROR, WARN, TRACE, or FATAL.
  Allow bullet lists of paths and URLs. Missing RULED-OUT fails. Missing RULED-OUT fails.
- **Call site:** Fan-out and research/diagnosis brief emission refuse to emit
  when the lint exits non-zero. Wording lives in `fan-out-brief.md` and
  `orchestration.md`.
- **Query-before-brief:** After bootstrap (or at stage boundary before the
  next dispatch), the conductor runs `resume-packet.ts where` (or reads the
  packet path already known) and reads accepted Lessons lines from the ledger
  when present. Record a Decisions line or trajectory step that those reads
  happened before the dispatch script invocation. Workers never perform this
  read against the shared ledger.
- **Test seams:** (1) unit tests for `brief-lint.ts` with golden good/bad
  briefs; (2) `workflow-contracts.test.ts` wording for RULED-OUT, pointer-only
  CONTEXT, and query-before-brief call sites; (3) a trajectory fixture
  `query-before-dispatch` that expects resume-packet (or Lessons read marker)
  before the worker dispatch substring. These are the smallest complete proof
  of the three acceptance criteria. They catch template and ordering
  regressions; they miss a live host that ignores the workflow text.

## Risks / Trade-offs

- [Lint false positives on legitimate multi-line CONTEXT] → Allow bullet
  lists of paths/URLs; reject fenced blocks and lines that look like log
  timestamps or `ERROR`/`TRACE` dumps.
- [Query-before-brief adds latency] → Reads are local files; fail closed only
  when the packet path is claimed present but unreadable.

## Migration Plan

1. Land lint + tests.
2. Update brief template and orchestration/auto call sites.
3. Add trajectory fixture and contracts.
4. Docs follow in the same change if operator-facing commands change.

## Open Questions

None that block implementation.
