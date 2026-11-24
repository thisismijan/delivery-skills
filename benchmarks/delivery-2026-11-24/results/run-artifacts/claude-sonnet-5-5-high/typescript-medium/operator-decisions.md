# Operator decisions

1. Question: which model serves each tier (the runtime inventory)? Answer: the benchmark fixes routing, so every tier is resolved to `claude-sonnet-5-5-high`, recorded as the only model in `.delivery/routing/model-inventory.json`. The catalogue resolver does not list that id, so the resolution is applied by hand per the benchmark adaptation.

2. Question (step 5a, test seam approval): are these the test seams for the change? Seams: (a) `parseQuery` and `QuerySyntaxError` from `src/query.ts`, the highest public seam for term structure and the six syntax errors; (b) `searchTasks` (with `matchesQuery` reached through it) from `src/query.ts`, for matching, ordering, and combining rules, with tasks built through the existing `makeBoard` helper as `test/filter.test.ts` does; (c) one import through the package barrel `src/index.ts` to prove the re-export. No fake is needed, there is no system boundary. Only one seam set is viable, so no alternatives were weighed. Answer: approved as proposed (the skill's default is to take the recommended option).

3. Question (step 7a, approach challenge verdict "gaps"): add the listed cases to the spec or name them out of scope? Answer: add them as scenarios (whitespace variants including a carriage return, quoted field value errors, whole-value status matching), as the skill directs, without widening the ticket's scope.

4. Question (step 7b, explain-back verdict "gaps" on attempt 1): how to close the missing interface shape? Answer: revise the design to state the exact declarations from the ticket's interface, then run explain-back again as attempt 2, which proceeded.

5. Question (step 10, board sync): move the ticket to the ready column? Answer: ran the sync as the skill says; it was skipped because the repository has no confirmed board map, so the ticket status is unchanged.

## Execute stage

6. Question (step 3c, characterization pass for `src/index.ts`, which no test referenced): pin it before the change's tests? Answer: yes, as the skill directs. Wrote `test/index.test.ts` pinning the barrel's current exports, committed it alone as `test: characterize current behaviour`, and kept it out of the red gate.

7. Question (step 3, ticket status sync to in-progress): move the ticket? Answer: ran the sync as the skill says; it was skipped because the repository has no confirmed board map.

8. Question (step 8, no lint gate): the repository has no linter or formatter configured (only the test and typecheck scripts). Answer: record a lint artifact saying so and rely on the test and typecheck gates; add no tooling, which would widen scope.

9. Question (step 8, a test expectation contradicted the spec): the implementer role reported the negated-phrase test expected creation order where the spec says the order given (the board lists tasks by column). Answer: followed the test-contradicts-spec route. The test writer role corrected that one expectation only, committed separately before the source commit, and no other assertion was changed.

10. Question (step 9, plan drift): `README.md` changed and the plan's file list does not name it. Answer: drift alone does not stop the run. The design and proposal both call for the README module row, so it stays, and the drift is passed to the holdout review in `plan-drift.json`.

11. Question (design left open): does a quoted field value get the same `@` and `#` prefix removal as an unquoted one? Answer: yes, so quoted and unquoted values behave alike (recorded in the implementer handoff as a decision).

12. Question (step 10, stop point): run the holdout review? Answer: no. The benchmark ends this stage after building the reviewer's inputs.
