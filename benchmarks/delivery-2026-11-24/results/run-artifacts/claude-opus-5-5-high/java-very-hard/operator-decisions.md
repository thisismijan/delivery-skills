# Operator decisions for /draft LOCAL-1

No human operator was available. Each decision below was taken as a careful
operator would from the ticket alone, choosing the skill's recommended or
default option and never widening scope.

## 1. Test seam approval (step 5a)

**Question:** Do you approve these test seams for LOCAL-1?

- The public API of the `com.example.library` package (`LoanService`,
  `MembershipType.maxActiveLoans()`, `Loan.renewals()`, and the two new
  exceptions), driven one call at a time on real in-memory `Catalog`,
  `MemberRegistry`, `DueDatePolicy` and `FineCalculator`, with the existing test
  `MutableClock` as the only controlled fake.
- The same `LoanService` API driven from a concurrent JUnit harness (JDK
  executor, a start latch so the calls overlap, repeated rounds, a timeout so a
  deadlock fails rather than hangs, invariant checks after every thread has
  joined).

The alternatives were a test-only interleaving hook inside `LoanService`, or a
new stress-testing dependency such as jcstress.

**Answer:** Approved as recommended. These seams are the existing, highest
public seam and the fewest that cover every rule. The alternatives add a test
extension point or a dependency that the ticket does not need, which would widen
scope. The concurrent harness is probabilistic, so it cannot prove there are no
races. `design.md` records that limit and the single-lock design that mitigates
it.

## Notes (not operator questions)

- Model routing: the benchmark fixes routing, so the only model in
  `.delivery/routing/model-inventory.json` is `claude-opus-5-5-high`. The
  catalogue resolver reports no live `standard` model in that inventory. As the
  benchmark directs, every tier is treated as resolved to that model.

# Operator decisions for /execute LOCAL-1

No human operator was available. The execute skill asked no operator question
before the holdout review, which is where this stage ends. The choices below are
the ones a careful operator would otherwise have been consulted on. Each takes
the default or the narrowest option, and none widens the scope.

## 1. Which commands count as lint and type check

**Question:** The repository has no linter, formatter or type-check script, only
Maven. What should the lint and type-check gates run?

**Answer:** Use the JDK's own compiler and add no tool or build change.
- Lint: `javac --release 21 -Xlint:all,-serial -Werror` over every main and test
  source. The `serial` category is excluded because no exception class in the
  repository declares a `serialVersionUID`, and the untouched baseline already
  fails that check.
- Type check: `javac --release 21` over the same sources with the JUnit API on
  the classpath.
Both compile into their own folders under `.review/`, so they can run at the
same time as the Maven test gate without touching `target/`. There is no
formatter to run before commits.

## 2. How the test gates see each test file

**Question:** The test gate needs each expected test file path to appear in the
command's output, but Maven's test runner prints class names, not paths.

**Answer:** Run `mvn -o -B clean test -Dmaven.compiler.verbose=true`. Compiler
verbose output names every source file by absolute path, so the expected test
paths are given as absolute paths. Offline mode (`-o`) uses the dependencies
already in the local Maven repository.

## 3. A renewal scenario whose starting state cannot occur

**Question:** The scenario "Renewed due date moves forward to the next open day"
starts from a loan whose current due date plus the loan period falls on a
Sunday, in a library closed on Sundays. Every loan period (21, 14 or 28 days)
is a whole number of weeks, and a due date is always an open day, so that state
cannot be reached. Escalate, edit the approved spec, or test the rule another
way?

**Answer:** Test the rule another way, and leave the approved spec unchanged.
The test keeps the library closed on Sundays and adds a holiday on the Saturday
the renewal lands on, so the date moves past the Saturday and the Sunday to the
following Monday. That checks the requirement (the renewed date moves to the
next open day) as closely as the domain allows. Task 1.41 is marked done on
that basis, and the review packet carries the test writer's note about it.

## Notes (not operator questions)

- Characterization: `MembershipType.java` had no test referring to it, so it was
  pinned first (`MembershipTypeTest`, committed alone as
  `test: characterize current behaviour`, gate green on its commit).
- Model routing: implementation selection printed `sonnet`, which maps to the
  `standard` tier. The benchmark resolves every tier to `claude-opus-5-5-high`.
- Board status: the move to in-progress was skipped because the repository has
  no confirmed board map.
- Before the gates, a scratch copy of the code with the lock removed was run
  against the concurrency tests. 8 of the 9 failed, which shows the harness can
  detect the races the spec rules out.
