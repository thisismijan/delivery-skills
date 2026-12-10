# Review edge cases

Read the matching section below when `/code-review-max` hits a second model family, an empty lens plan, a lens report refusal, or a Medium-or-higher confirmed finding.

## Second family

Read this when `model-catalogue.ts second-family standard` prints an `otherFamily` model.

When `otherFamily` names a model, run exactly one lens on it in place of the
standard model: the correctness and security lens when it runs, otherwise the
first lens the plan runs. Every other lens keeps the standard model, so the lens
count and the cost stay the same, and one seat has different blind spots.

## No lenses

Read this when the fan-out result's `lenses` array is empty.

Do not dispatch review-lens subagents. Run the coverage command with no reports
so the skip is recorded. Write `.review/mr-<iid>/skipped-workers.json` naming
`review-lens` and persist it even when `routingProfiling` is `off`:
```
bun "${FACTORY_ROOT}/scripts/record-skip.ts" persist "<repo>/.delivery/routing" "review-mr-<iid>" ".review/mr-<iid>/skipped-workers.json"
```
One call also refreshes the scorecard, which counts avoided workers. It never
estimates tokens saved.

The coverage result then has the status `skipped`, which means no lens ran. Go
to adjudication with no candidates. It adds no second skipped-worker entry,
because the skip is already recorded for `review-lens`.

## Coverage repair

Read this when the coverage command refuses a lens report, or when a lens's candidates cannot be read in the lens format.

A lens report is advisory output (`subagent-outputs.ts policy review-lens`):
when the refusal names a lens report that has no `Examined files:` list or
cannot be read, give that same lens one repair turn with the script's message,
asking only for its corrected report and no new review, then run `coverage`
again. A second refusal stops the review. A lens whose candidates cannot be
read in the lens format gets the same single repair turn. Adjudication output
is gating and is never repaired.

## Variant search

Read this when adjudication confirms a finding at Medium or higher.

For each finding you confirmed at Medium or higher, search for the same root
cause elsewhere before writing the output: the same call, the same missing
guard, the same unchecked input. Search the changed files and their sibling
paths (the same folder, and files in the change's affected areas that call or
are called by the changed code), never beyond the change's affected areas.
Verify each further instance the way you verified the finding, by steps 1 to 4.
List every confirmed instance under that finding as **Also at:** with its path
and line. Do not raise an instance as a separate finding, so the fix is one
round, not one per copy. Low findings get no variant search.
