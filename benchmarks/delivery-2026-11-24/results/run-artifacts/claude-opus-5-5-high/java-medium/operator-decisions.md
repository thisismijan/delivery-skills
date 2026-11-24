# Operator decisions for /draft LOCAL-1

No human operator was available. Each decision below was taken as a careful
operator would from the ticket alone, using the skill's recommended or default
option and without widening scope.

## 1. Test seam approval (draft step 5a)

**Question (choose phase).** The draft needs explicit approval of the test seams
before any spec is written. Two seam sets are viable:

- **Option A, calculator only.** Test the new rules through `FineCalculator`
  (both constructors, `fineFor(LocalDate, LocalDate)` and
  `fineFor(Loan, LocalDate)`) and the validation through the `FinePolicy`
  record constructor. Catches every numbered rule at the class that implements
  it. Misses a regression in how `LoanService.returnCopy` hands the loan and
  today's date to the calculator, which rule 8 names explicitly.
- **Option B, calculator plus one lending-desk return.** Option A, plus one
  `LoanService.returnCopy` test in the existing `LoanServiceTest` style
  (`MutableClock`, real `Catalog` and `MemberRegistry`), where the service is
  given a calculator built from a policy. Catches the same rules and also the
  wiring rule 8 promises. Costs one extra test at an existing seam; no new
  fake or boundary.

No material data-structure or system-design difference: both use the same
production code; B only adds one test at an already stable public seam.
Fully reversible: a test can be added or dropped later.

**Answer.** Option B. It is the recommended option: rule 8 states the
lending-desk behaviour in so many words ("So `LoanService.returnCopy` reports
fines under the new rules"), and Option A would leave that sentence proven only
indirectly. The recommendation and the choice agree. Scope is not widened: no
`LoanService` production change is proposed, only a test of behaviour the
ticket requires.

**Controlled fakes.** None beyond the existing test `MutableClock`. The
library calendar is a real value object built with chosen closed days.

## 2. Model routing for this draft

**Question.** The `standard` tier does not resolve from the recorded model
inventory, which holds only `claude-opus-5-5-high`. Stop, or run the
standard-tier roles on the only available model?

**Answer.** Run them on `claude-opus-5-5-high`. The benchmark fixes routing so
that this model is the model for every tier.

# Operator decisions for /execute LOCAL-1

## 1. Model routing for this build

**Question.** `model-catalogue.ts resolve standard` finds no live standard-tier model in the
recorded inventory, which holds only `claude-opus-5-5-high`. The test writer and, through
`select-model.ts implement medium` printing `sonnet`, the implementer are standard-tier roles.
Stop, or run them on the only available model?

**Answer.** Run them on `claude-opus-5-5-high`. The benchmark fixes routing so that this model is
the model for every tier. The frontier tier resolves to the same model for the holdout review.

## 2. Host tool inventory

**Question.** `mcp-inventory.ts fresh` reported the recorded inventory as empty, so not fresh.
Record it again with what?

**Answer.** Record an empty inventory again. This benchmark has no forge or tracker tools, and
work items are local files, so no host tool may be named.

## 3. Lint, typecheck and formatter commands

**Question.** The repository has no linter, formatter or typecheck script, and the factory config
names none. What do the lint and typecheck gates run, and what formatter runs before each commit?

**Answer.** No formatter runs, because the repository has none and adding one would widen scope.
Lint compiles the production sources with `javac -Xlint:all,-serial -Werror --release 21`. The
`serial` warning is left out because it fires only on five existing exception classes this change
does not touch. Typecheck compiles production and test sources with `javac --release 21` against
the JUnit 5.10.2 jars the build already uses. Both write to scratch folders under the review
directory, so they can run in parallel with the Maven test run without racing on `target/`.
The exact commands are `lint.sh` and `typecheck.sh` in the review directory.

## 4. Red gate command corrected after a refused first run

**Question.** The first red gate run (`red-gate-0f343e7.json`, command kept as
`red-command-attempt-1.json`) exited 1 with "the output left out an expected new test file".
The new tests did fail, with compile errors naming all three test files. But the gate matches
whole path tokens exactly, and Maven prints absolute paths while that command listed relative
ones. The run did not show that the tests passed without an implementation, which is the
escalation the skill names. Stop and escalate, or correct the command and run the gate again?

**Answer.** Correct the command and run the gate again, keeping the first artifact. This was a
defect in the command file written in this step, not a result about the tests. The corrected
`red-command.json` lists absolute test paths and runs `mvn -o clean test
-Dmaven.compiler.verbose=true`, so a passing run also names each test file as it is compiled,
and Surefire reports each test class running. That form was first checked on the base commit in
a scratch worktree, which was then removed. The second run (`red-gate-0f343e7-attempt-2.json`)
satisfied the red gate. The green gate uses the same command form. Both red artifacts go to the
holdout reviewer.

## 5. Ticket status move

**Question.** `board-status.ts sync ... in-progress` skipped the move because the repository has
no confirmed board map. Move the ticket another way?

**Answer.** No. The skill says to name the skip and continue, and never to move a ticket any
other way.
