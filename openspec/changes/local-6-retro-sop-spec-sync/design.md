# Design

## Context

See proposal.md. Retro already reads grooming `decisions.md` and the ledger as
primary sources, and already ends with proposals the operator turns into
tickets. This change adds one workflow step that turns settled rulings and
acknowledged facts into documentation sync proposals. No script changes.

## Goals / Non-Goals

**Goals:** surface durable rulings and acknowledged `needs-validation` facts
that repository docs do not reflect; give each a source link and a suggested
target; report plainly when there are none; keep retro read-only for docs.

**Non-Goals:** editing `openspec/specs/`, ADRs, or runbooks during retro;
changing `factory/scripts/needs-validation.ts` or its acknowledgement gating;
editing Step 11 (token cost review); adding a script.

## Decisions

- **Step placement:** a separate Step 11a before Present. Step 11 belongs to a
  parallel change and existing step-number assertions stay valid, so no step is
  renumbered.
- **Two sources:** `.delivery/grooming/*/decisions.md` files in scope and
  `acknowledged needs-validation` lines in the ledger's `## Approvals` section.
  Both are primary records, matching the retro's rule to read the record and not
  a summary of it.
- **Durable means not yet reflected:** a candidate is listed only after retro
  checks `openspec/specs/`, ADRs, and runbooks and finds the ruling or fact
  missing. One-ticket rulings are not durable.
- **Honest empty result:** with no candidates retro says no SOP or spec sync
  candidates were found rather than inventing one.
- **Proposal only:** the step emits proposal or ticket text, creates no work
  item, and a `Never` rule pins that retro edits no repository docs or specs.
- **Test seam:** contract assertions in `delivery-specs.test.ts` on the step's
  position, sources, candidate fields, empty-result sentence, and the `Never`
  rule.

## Risks / Trade-offs

- [Parallel edits to `retro.md`] -> This change adds Step 11a and single lines
  in Present, Ledger writes, and Never; Step 11 is untouched.
- [Retro cannot read a decisions file] -> Recorded as a gap, matching Primary
  sources.
- [Noise from trivial rulings] -> Only durable rulings or facts not already in
  the docs qualify.
