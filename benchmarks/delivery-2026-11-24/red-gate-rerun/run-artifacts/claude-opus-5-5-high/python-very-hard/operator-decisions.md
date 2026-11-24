# Operator decisions for /execute LOCAL-1

No human operator was available. Each decision below was taken the way a
careful operator would take it from the ticket and the skill alone, using the
skill's recommended or default option and never widening the scope.

## Model routing for the standard tier

**Question.** The change's complexity is recorded as medium, so the test
writer and the implementer run on the standard tier. The recorded model
inventory holds only `claude-opus-5-5-high`, and the catalogue reports no live
standard model. Which model writes the tests and the code?

**Answer.** `claude-opus-5-5-high`. The benchmark fixes routing to this one
model for every tier, so the standard tier is treated as resolved to it. The
frontier tier resolves to the same model in the catalogue.

## Work-item provider and the ticket file

**Question.** The repository has no `.delivery/` folder, so no work-item
provider is confirmed and there is no local LOCAL-1 file. The provider check
says to confirm one with `/delivery init`. Should a provider be set up, and
which file is the ticket?

**Answer.** No provider is set up and no work item is created; that would be
a write this stage does not own. The provider check guards reading or writing
a work-item note, and steps 1 to 10 write none. The ticket file given to every
packet is the run's own `ticket-input.json`, which holds the LOCAL-1 ticket
text the spec was drafted from. The board sync to in progress skipped because
the repository has no confirmed board map, so the ticket's status was left
alone.

## Lint and typecheck commands

**Question.** The repository configures no linter or type checker; its README
names only `python3 -m pytest -q` and `python3 -m compileall -q src`. `ruff`
and `mypy` are installed, but ruff's default user configuration flags style
the repository uses on purpose (for example `Decimal("0")`, which the approved
interface itself uses), and ruff's formatter would rewrite existing files.
Which commands are the lint and typecheck gates?

**Answer.** Lint is `ruff check --isolated --select E9,F --line-length 100 src
tests`: syntax errors and pyflakes defects only, ignoring user configuration,
so no style the repository does not follow is imposed. Typecheck is
`python3 -m mypy src`. Both pass on the base code. Because the lint gate
checks no formatting, no formatter is run before commits and no existing file
is reformatted.

## Characterization pass

**Question.** The characterization check listed `src/ledgerlite/errors.py` as
pinned because no test references it. What should be pinned?

**Answer.** Only the behaviour the change can reach: every existing error is a
`LedgerError`, and each error's message and attributes as the current code
produces them. These tests went in `tests/test_errors.py`, committed alone as
`test: characterize current behaviour`, and are kept out of the red gate.

## The first characterization gate run could not see the test file

**Question.** The first characterization gate run exited non-zero, but not
because a test failed: all 15 tests passed, and the gate refused because
`pytest -q` prints no file names, so it could not confirm the expected test
file ran. Is that a failing characterization run, which stops the stage?

**Answer.** No. The tests passed; the command was built so the gate could not
see them. The command was changed to verbose output (`pytest -v`) so the gate
can see each test's file, and the gate was run again under a new name,
`characterize-gate-eebb8f0-run2.json`, which passed. The refused report is
kept, and both go to the holdout reviewer. The same verbose form is used for
the red and green commands.

## Lint and typecheck results recorded under the wrong name in the fix round

**Question.** In the fix round for the type error, lint and typecheck were
started from the shell before the fix commit was made, so their results were
saved as `lint-.json` and `typecheck-.json`, with no commit in the name. The
fix was already in the working tree, and both passed. What should be done?

**Answer.** Run lint and typecheck again against the committed fix,
`c6ede46`, under the correct names. This records the result for that commit
for the first time; it does not reconstruct evidence for an earlier state.
Both passed. The wrongly named files are kept unchanged, since the review
folder is append-only, and are given to the holdout reviewer with every other
lint and typecheck result.
