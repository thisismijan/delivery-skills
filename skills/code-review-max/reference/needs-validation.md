# Keeping a needs-validation item

Read this before keeping a candidate as needs-validation under adjudication step 8, that is, when its harm depends on a fact outside the repository.

8. Keep a candidate as **needs-validation** instead of dropping it under step 7
   only when all of these hold: the code at the pinned head shows the bad
   behaviour; the harm depends on one named fact outside the repository, such
   as a replica count, a production setting, or a deployment topology; you
   searched the repository for that fact (configuration, manifests, CI deploy
   jobs, runbooks, `design.md`) and did not find it; and you can write down the
   missing fact and an owner check. If the repository does show the fact, the
   candidate is judged by that fact. If any condition fails, drop it under
   step 7. "I am not sure" is not a missing fact. The owner check is read-only
   and names where the owner looks, for example "read the replica count for
   this service in the deploy dashboard". Never run that check, and never probe
   a live environment.

## Unproven blast-radius facts

A blast-radius claim names one fact the change is safe because of. Grade it on
the confidence ladder: 1 `asserted`, 2 `grep-static`, 3 `unit-tested`, 4
`integration-tested`, 5 `reproduced-live`. Cite the evidence for the rung.

Look where grep stops before you rely on a search: dynamic dispatch, reflection
or metaprogramming, string-keyed registries or dependency injection, config,
environment, and route tables, serialization and wire contracts, SQL and
migrations, and cross-repo or external callers.

Fail closed. When the safety fact rests only on rung 1 or 2, or a blind spot the
change can reach is unchecked, keep it as a needs-validation item. This applies
even when the harm is inside the repository, because the proof is what is
missing. The missing fact is the safety fact. Give the item no severity, write
the owner check as one read-only line, and never probe a live environment.

Add the line `Confidence rung: <1 to 5> (<label>)` under the owner check, for
example `Confidence rung: 2 (grep-static)`. The line is an annotation. The item
id comes from the path and the missing fact only, so adding, changing, or
removing the line never changes the id, and a carried item keeps its
acknowledgement.

A safety fact on rung 3, 4, or 5 with every reachable blind spot checked is
verified. Cite its rung and evidence in the report. Do not raise an item for it.
`scripts/needs-validation.ts` holds the same rules as `classifyBlastRadiusClaim`.
