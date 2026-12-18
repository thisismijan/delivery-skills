# Spec authoring edge cases

Read the matching section below when a `/draft` step hits one of these authoring rare branches.

## Seam options

Read this at step 5a when two or more seam sets are viable, before asking for approval.

When two or more seam sets are viable, first follow the delivery conductor's
**Human decision brief**. Explain what each option catches and misses,
relevant complexity or concurrency consequences, and boundary, coupling,
reliability, and operability effects. Do not invent differences when the seams
are materially equivalent.

## Held-out samples

Read this at step 5a when an acceptance criterion is met by a rule written from sample data (patterns, thresholds, keyword lists, mappings, or classifications).

For such a rule, the samples the rule is written from cannot be its only test,
because a rule always fits the data it came from. Before anything is built, set aside some
real samples the rule will not be written from. Label each one from its source,
never by running code, and save them with their labels under
`.review/<changeName>/held-out-samples/`, which is gitignored and never part of
the spec. Record in `design.md` how many were set aside and where they came
from, not what they contain. When no samples can be set aside, say so in
`design.md`; the change description then names the rule under "What the checks
do not prove".

## Design record

Read this at step 5a when the feasibility `complexitySignal` is `medium` or `high`.

When `complexitySignal` is `high`, the checkpoint must also show a small
**usage sketch**, a **type or signature sketch**, and at least one **rejected
alternative** with the reason it loses. Persist these in `design.md` after
selection.

**Rejected alternatives.** When `complexitySignal` is `medium` or `high`,
`design.md` has a `## Rejected alternatives` section. List each material option
not taken, with the one-line reason it loses: the seams not chosen at the
checkpoint, any alternative the approach challenger named, and any option the
grooming decisions log rejected for this ticket. The holdout reviewer fails a
diff that implements one of them, so an implementer cannot drift back to a
design that was already turned down. A low-complexity change may leave the
section out.

## Durable scenarios

Read this at step 7 when the ticket removes or migrates behaviour.

For a **removal** ticket, the durable coverage is *deleting the removed
behaviour's existing tests*, so the scenario says that behaviour is gone from
the surface, not "the old route returns 404 forever". For a **migration**
ticket, assert the new steady state (the feature works via the new stack), not
"no trace of the old stack remains".

## Test archetypes

Read this at step 5a and step 7 after running `characterize.ts archetypes`.

Persist the returned archetype(s), rationale, and checklist in `design.md` and
reflect them in `specs/` scenarios before running `generate-tasks.ts`:

- **`differential`:** For migrations, replacements, or behavior-preserving
  refactors, require capturing baseline outputs on representative real and
  boundary inputs before production edits and asserting exact equivalence
  against the updated implementation after edits.
- **`property-based`:** For parsers, serializers, state machines, routers,
  schedulers, normalizers, matchers, and policy or guard evaluators, name the
  explicit invariants (round-trip, idempotence, ordering, determinism, or
  fail-closed denial) and verify them across varied or deterministically
  generated inputs using existing or built-in helpers without auto-installing
  third-party libraries.
- **`end-to-end`:** For user-facing flows or API/CLI contract surfaces,
  exercise the real public entry point across both a happy path and an expected
  failure or rejection case without mocking internal collaborators.
- **`example-unit` (default):** Cover each scenario through the narrowest
  stable public seam while keeping existing characterization pinning unchanged.
