# Operator decisions

1. Question: Which model resolves the `standard` and `frontier` tiers?
   Answer: The benchmark fixes routing, so every tier resolves to `claude-sonnet-5-5-high`. The model inventory lists only that model. The catalogue resolver finds no catalogue model in that inventory, so the adaptation applies instead.

2. Question (step 5a, test seam approval): Which test seams prove the behaviour?
   Answer: Approved one seam, the public `Board` API in `test/board.test.ts`, using the existing `makeBoard` helper and the board's event log size. It is the highest stable public seam, it already exists, and one seam covers every scenario. It catches wrong counts, order, limit logic, staleness, and stray events or board changes. It misses the web client's rendering, which is out of scope. The type export from `src/index.ts` is proven by a type import in the same test file, which `tsc --noEmit` checks since the test folder is in the TypeScript project. No fake is needed because there is no system boundary.

3. Question: Dispatch the optional read-only roles (approach challenger, explain-back reader, readiness reviewer)?
   Answer: The change is medium complexity by the scripted verdict, so all three run. This host cannot start subagents, so I performed each role myself from its prompt, in order, and saved the verdicts under the review folder.

4. Question: Create the OpenSpec root, because the repository has none?
   Answer: Yes. `openspec new change` created `openspec/` by itself; the change needs it and nothing else was added.

5. Question: Move the ticket to the ready column?
   Answer: The skill syncs the board after the spec-ready note. The sync was skipped because this repository has no confirmed board map, so the ticket status stays as it is.

## Execute stage

6. Question (step 3a, re-entry): Is there prior state to reconcile, and should the forge be asked for an open change?
   Answer: No prior state: the review folder held only draft-stage notes, there were no commits after the spec, and the worktree was clean. The benchmark has no forge, so the open-change lookup was not run and no change exists.

7. Question (step 3c, characterization): `src/index.ts` was listed as unpinned because no test referenced it. Pin it?
   Answer: Yes, the skill requires it. I wrote `test/index.test.ts` for the entry point's exports and a round trip through it, passed it on the unchanged code, and committed it alone as `test: characterize current behaviour`. It is kept out of the red gate.

8. Question (step 3b): Is the unit a scripted mechanical edit?
   Answer: No. It adds a new method and type, so the work stays tests first.

9. Question (step 6, model selection): Which model implements?
   Answer: The scripted selection printed `sonnet` for a medium change, which maps to the standard tier, and the benchmark resolves every tier to `claude-sonnet-5-5-high`.

10. Question (step 8, lint): What is the lint gate?
    Answer: The repository has no lint or format command and no linter installed, so there was nothing to run. I recorded that in `lint-ffa3241.json` as not run, with the reason, and used the type check as the only static check. I did not add a linter, since the spec does not call for one.

11. Question (step 9): Which tasks are proven done?
    Answer: All of them. Every test task is covered by a passing test in the green gate and the implementation task by the passing suite and type check. I committed the ticked list as its own docs commit.

12. Question (step 10): Run the holdout review?
    Answer: No. The benchmark stops after the reviewer's inputs are built, and a separate reviewer runs it.
