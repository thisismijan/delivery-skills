# Operator decisions for LOCAL-1 (draft stage)

No human operator was available. Each decision below was taken from the ticket alone, using the
skill's recommended or default option and without widening scope.

## 1. Test seam approval (draft step 5a)

**Question:** Do you approve these test seams for LOCAL-1?

- One seam: the public `LoanService` API, observed through its return values, its exceptions, and
  copy status read through `Catalog.getCopy(...).status()`, driven by JUnit 5 with the existing
  `MutableClock` test double as the controlled clock.

**Answer:** Approved. It is an existing seam (already used by `LoanServiceTest` and
`ReservationTest`), it is the highest stable public seam the ticket names, and one seam covers
every numbered rule and acceptance criterion. The only system boundary, the clock, already has a
controlled fake. No second seam set is materially different, so no options brief was needed.

# Operator decisions for LOCAL-1 (execute stage)

No human operator was available. Each decision below was taken from the ticket and the approved
spec alone, using the skill's default and without widening scope.

## 1. Lint and typecheck commands (execute step 8)

**Question:** The repository configures no linter, formatter or separate type checker, and the
skill requires lint and typecheck gates beside the test suite. What should those gates run?

**Answer:** Use the JDK compiler, which the repository already depends on, and add no tool or
configuration. Typecheck compiles every main and test source with `javac`. Lint compiles them with
`javac -Xlint:all,-serial -Werror`. The `serial` warning is excluded because every existing
exception class in the repository already omits `serialVersionUID`, so it is the repository's
convention rather than a defect this change should fix. Both write class files to a scratch
directory so they can run in parallel with the Maven test run without sharing `target/`. With no
formatter configured, there is nothing to run in fix mode before a commit.

## 2. Characterization pass scope (execute step 3c)

**Question:** The characterization check listed ten existing files with no test that references
them. How much of their behaviour should be pinned before the change?

**Answer:** Pin only what the change can reach, as the skill says: the reservation queue, the loan
store, return receipts and fines, membership loan periods, and the lending desk's refusals and their
messages. Behaviour the approved spec deliberately changes (reserving while a copy is on the shelf,
returning a copy whose book has a queue) is not pinned. The five test files were committed alone as
`test: characterize current behaviour` and passed on the unchanged code.

## 3. Making the test gate see Maven's test files (execute steps 3c, 5 and 8)

**Question:** The test gate requires every expected test file path to appear in the command's
output, and Maven's normal output names test classes, not files. How should the gate commands be
written?

**Answer:** Run Maven with `-X`, whose compiler output lists every test source by absolute path,
and give the gate absolute paths. The first characterization run, without `-X`, passed all its
tests but was refused for that reason; its report is kept as `characterize-gate-ff62c74.json` and
the passing rerun as `characterize-gate-ff62c74-run2.json`. The limitation is that `-X` lists every
test source, so the path check shows the files were compiled in the run; the per-class test counts
in the same output show they ran.

## 4. Model tiers (execute steps 4, 6 and 7)

**Question:** The model catalogue cannot map the `standard` tier to the only advertised model.
Which model plays the test writer and the implementer?

**Answer:** The benchmark fixes routing to a single model for every tier, so `standard` and
`frontier` both resolve to `claude-opus-5-5-high`, recorded alone in
`.delivery/routing/model-inventory.json`. The implementation selection printed `sonnet`, mapped to
`standard`, so no frontier justification was needed.
