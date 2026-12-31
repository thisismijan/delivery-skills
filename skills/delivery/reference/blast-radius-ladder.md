# Blast-radius confidence ladder

Read this when a review or readiness check makes a blast-radius claim, that is, a statement that a change cannot break something outside the diff.

## One fact it is safe because of

For every non-trivial blast-radius claim, write the single load-bearing fact that makes the change safe, for example "this call only removes entries that are already dead". One fact per claim. If the fact holds, the other risks fall with it. If you cannot name one fact, the claim is not ready to rely on.

Grade that fact, not the prose around it.

## The five rungs

| Rung | Label | Meaning |
|------|-------|---------|
| 1 | `asserted` | Claimed in prose or a commit message. Nothing was checked. |
| 2 | `grep-static` | Static search, grep, or type-check inference only. |
| 3 | `unit-tested` | An automated unit or contract test runs it, with mocked boundaries. |
| 4 | `integration-tested` | A test runs it across real module, service, or database boundaries. |
| 5 | `reproduced-live` | Reproduced and observed in the running application. |

Say which rung the fact reached and cite the evidence for it: a test name, a command and its result, or a `file:line`. A rung without evidence is rung 1.

## Look where grep stops

A search cannot see these. Check each one the change could reach, and say it was checked even when it found nothing.

- Dynamic dispatch: callbacks, handlers, plugins, and events chosen at run time.
- Reflection and metaprogramming: code that is built or called by name.
- String-keyed registries and dependency injection: lookups by a name or token.
- Config, environment, and route tables: settings, flags, and route or job wiring.
- Serialization and wire contracts: stored or sent payloads, and other readers of the same bytes.
- SQL and migrations: columns, queries, and data that already exists.
- Cross-repo and external callers: other repositories, clients, and scripts.

## Fail closed

A load-bearing safety fact that rests only on rung 1 or rung 2, or that has an unchecked grep blind spot, is not proven. Emit it under `### Needs validation` using `skills/code-review-max/reference/needs-validation.md`:

- Give it no severity. It is not a finding.
- The missing fact is the safety fact. The owner check is read-only. Never run it, and never probe a live environment.
- Add the line `Confidence rung: <1 to 5> (<label>)` to the item. The line is an annotation. It does not change the item id, so a carried item keeps its id and its acknowledgement.

A fact on rung 3, 4, or 5 with every blind spot checked and evidence cited is verified. Cite the rung and the evidence in the report instead of raising an item. A rung 3 to 5 claim with an unchecked blind spot or no evidence is routed like rung 1 or 2.

`scripts/needs-validation.ts` holds the deterministic helpers: `CONFIDENCE_RUNGS`, `GREP_BLIND_SPOTS`, `classifyBlastRadiusClaim`, and `routeUnprovenClaimsToNeedsValidation`.
