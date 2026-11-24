# Red gate refusals

This applies when the red gate in step 5 exits non-zero. Read
`evaluation.kind` from the report. `docs/reference.md` lists every kind.

## `did-not-load`, on the first red run of the change

The new tests failed to import or compile, so no assertion ran. This happens
when the tests call a module, type, function, or method the change
introduces.

1. Dispatch the `test-writer` again, on the same model, with the report's
   `outputExcerpt`. Ask it to add or complete the **interface scaffold** and
   to change no assertion. The scaffold declares only the surface the tests
   call, and each body only raises not-implemented.
2. Append its handoff to `<reviewDir>/test-writer-handoff.md`.
3. Commit the scaffold and any test-file fix as a new test commit.
4. Run the red gate again under that commit's name:
   `red-gate-<new-test-commit>.json`.

Exit 0 → continue at step 6. Keep both red gate reports as evidence for the
holdout review.

## Every other kind, or a second `did-not-load`

**Stop + escalate**, no MR. Name the kind and quote the reason.
`passed-without-implementation` means the new tests passed before any
implementation exists, which points to empty tests or a change that does
nothing.
