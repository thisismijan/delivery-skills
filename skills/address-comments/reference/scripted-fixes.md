# Scripted fixes for action comments

Read the matching section in step 6 before dispatching the `implementer` when an action comment is a suggestion fence or a bounded mechanical edit.

## Applying a suggestion fence

Read this in step 6 when an action comment's body is only a suggestion fence
on a new-side line, before dispatching the `implementer` for its fix.

Write that comment to `<reviewDir>/comment-<commentId>.json` and, where step 6
would dispatch the `implementer` for the fix, run instead:
```
bun "${FACTORY_ROOT}/scripts/forge-comments.ts" apply-suggestion "<reviewDir>/comment-<commentId>.json" "<repoRoot>"
```
Non-zero exit → **stop + escalate**. When `apply` is `script`, the helper
already replaced that line, so do not dispatch the `implementer` for it.
Persist that skip with `record-skip.ts` naming `implementer`, even when
`routingProfiling` is `off`. It never estimates tokens saved. When `apply` is
`model`, continue with the comment's route in step 6. A bug still needs its
red test first, and the green gate, lint, and typecheck still run.

## Mechanical-edit units for an action comment

Read this in step 6 when a `bug` or `non-functional` comment names a bounded
rename, import-only, or format-only change, before dispatching the
`implementer` for its fix. For a `bug`, the red gate has already run.

Write the plan to `<reviewDir>/mechanical-edit-<commentId>.json` and classify it:
```
bun "${FACTORY_ROOT}/scripts/apply-mechanical-edit.ts" "<reviewDir>/mechanical-edit-<commentId>.json" "<repoRoot>"
```
Incomplete or free-text comments are not a unit. Persist the JSON plan. The
units it proves are listed in `$FACTORY_ROOT/reference/mechanical-edit.md`;
the helper's verdict decides. When `apply` is `script`, the helper already
wrote the files. Persist that skip with `record-skip.ts` naming `implementer`.
It never estimates tokens saved. Otherwise dispatch the worker step 6 names for
that class. Either way, the green gate, lint, and typecheck still run, and the
formatting, spec, and commit rules of step 6 still apply.
