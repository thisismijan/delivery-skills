# Operator decisions for the draft stage of LOCAL-1

1. Question (step 0, confirm this is a run): is this a named invocation?
   Answer: yes. The task dispatched the draft stage by name, so the run continued without the extra question.

2. Question (runtime model inventory): which models may be dispatched, and which model fills each tier?
   Answer: the inventory lists only `claude-sonnet-5-5-high`, as the benchmark requires. The catalogue resolver finds no listed model for the standard tier, so every tier is treated as resolved to this model. All reviewer roles (approach challenger, explain-back reader, first-pass reviewer) were done by this model in the same session.

3. Question (step 5a, test seam approval): do you approve the chosen test seams?
   Answer: yes, the recommended set. Three public seams: `add_months` called directly, the `RecurringSchedule` public methods, and `RecurringBiller.generate` against a real `Ledger`. No fake is needed because nothing crosses a system boundary. The reasoning is recorded in `design.md`.

4. Question (step 7a, approach challenge gap): add a scenario or name the gap out of scope?
   Answer: add scenarios. The schedule's readable attributes and defaults got their own requirement and two scenarios; tasks.md was regenerated.

5. Question (step 7b, explain-back gaps found while self-checking): which gaps to close?
   Answer: closed all of them by writing the full signatures and the two new ledger method names into `design.md`, using repository-relative paths marked new where they are new, and removing mentions of the ticket from the change files.

6. Question (step 10, board move): move the ticket to the ready column?
   Answer: the board sync ran and was skipped by the script because the repository has no confirmed board map. The ticket status was left as it is.

# Operator decisions for the build stage of LOCAL-1

1. Question (runtime model inventory): which models may be dispatched?
   Answer: the existing inventory lists only `claude-sonnet-5-5-high`. Every tier, including the implementer and the holdout reviewer tier, is treated as resolved to it. The test writer and implementer roles were done by this model in the same session, using their full prompts.

2. Question (step 3, board move): move the ticket to in-progress?
   Answer: the board sync ran and the script skipped it because the repository has no confirmed board map. The ticket status was left as it is.

3. Question (step 3c, characterization): pin the two files the check listed, `__init__.py` and `errors.py`?
   Answer: yes, the skill's default. Tests for the current exports and error messages were committed alone as `test: characterize current behaviour` and kept out of the red gate. The first gate run used `pytest -q`, which does not print file names, so the gate refused it; the run was repeated with `-v` and passed (both artifacts are kept).

4. Question (step 5, red gate command): the first red run exited 2 because the new test files fail at import, and the gate wants exit 1. Which command to use?
   Answer: add `--continue-on-collection-errors` so pytest exits 1 while still reporting that the new tests cannot run. No test was changed. Both artifacts are kept and both are in the review packet.

5. Question (step 8, lint and typecheck commands): the repository names no lint or typecheck command. Which to run?
   Answer: lint is `ruff check --select F,E9 .` (the default ruff rule set already fails on untouched files, so only the correctness rules are used) and typecheck is `mypy src`. Both were clean before the change and after it. No formatter is configured and several untouched files are unformatted, so new source files were formatted with `ruff format --line-length 100` (the repository's width) and committed test files were left as written.

6. Question (step 8, green command): which tests make up the full green gate?
   Answer: every test file in `tests/`, listed explicitly so the gate can see each file in the output.

7. Question (step 9, plan drift): the check flags `README.md` as unplanned. Stop or continue?
   Answer: continue, as the skill says drift alone does not stop the run. The README edit (layout lines and the rounding sentence) is named in the design and proposal text but not in the planned file list, so the reviewer is given the drift file.

8. Question (step 10): run the holdout review?
   Answer: no. The host adaptation stops after building the reviewer's diff and packet.
