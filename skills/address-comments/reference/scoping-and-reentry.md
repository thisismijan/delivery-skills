# Scoping and re-entry rules

Read the matching section below on re-entry gate verification (step 3), explaining outdated scoping verdicts (step 4), or empty in-scope comment sets (step 5).

## Reusing persisted gate evidence

Read this on re-entry, before reusing a per-comment or cumulative gate
artifact that an earlier run persisted under `<reviewDir>`.

Verify the artifact is still bound to the current commit, command, and test
file contents. The script calls verifyGateEvidence:
```
bun "${FACTORY_ROOT}/scripts/test-gate.ts" verify "<reviewDir>/red-gate-<commentId>-<test-commit>.json" "<reviewDir>/red-command-<commentId>.json"
bun "${FACTORY_ROOT}/scripts/test-gate.ts" verify "<reviewDir>/green-gate-<commentId>-<source-commit>.json" "<reviewDir>/green-command-<commentId>.json"
```
Non-zero exit means the evidence is stale or the command or tests changed, so
re-run the gate. Do not reuse it.

## How scoping marks a comment outdated

Read this in step 4 when a scoping result needs explaining, for example when a
reviewer asks why a comment was skipped. `forge-comments.ts scope` applies
these rules itself; this file explains its verdict and does not replace it.

A missing path or a new-side line past the end of the file is outdated. An
empty or whitespace-only body is outdated. A body that is only acknowledgements
such as LGTM, thanks, approved, or done is outdated. A body that is only a
mention is outdated. A body that is only a URL is outdated. A body that is only
emoji is outdated. A comment whose body is only a suggestion fence, and whose
suggested text is already in that file, is outdated. An unanchored comment, an
old-side anchor, or a path you did not look up stays in scope.

## No comments in scope

Read this in step 5 when scoping left no in-scope comments, so the
`comment-assessor` is not dispatched.

Write `<reviewDir>/skipped-workers.json` naming `comment-assessor` and persist
it even when `routingProfiling` is `off`:
```
bun "${FACTORY_ROOT}/scripts/record-skip.ts" persist "<repo>/.delivery/routing" "<changeName>" "<reviewDir>/skipped-workers.json"
```
One call also refreshes the scorecard, which counts avoided workers. It never
estimates tokens saved. Keep
`classification.json` as the scripted outdated verdicts, or `[]` when there
were none, then continue at step 6.
