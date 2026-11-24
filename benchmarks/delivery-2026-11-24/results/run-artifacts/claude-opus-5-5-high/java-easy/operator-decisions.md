# Operator decisions for LOCAL-1 (draft stage)

No human operator was available. Each question the draft skill puts to the operator was decided from the ticket alone, taking the skill's recommended or default option and never widening scope.

## 1. Test seam approval (step 5a)

**Question:** Do you approve these test seams for "Find books by author in the catalog"?

- Seam: the public method `Catalog.findByAuthor(String)`, driven by JUnit 5 tests in the existing `src/test/java/com/example/library/CatalogTest.java`, run with `mvn test`.
- Catches: case-insensitive whole-name matching, trimming of the given name, rejection of partial names, ordering by title ignoring case then by book id, the empty result, the `IllegalArgumentException` for a null, empty or all-whitespace name, and that the catalog's contents are unchanged after a lookup.
- Misses: nothing in the ticket's scope. There is no system boundary, so no fake is needed. It does not test performance on very large catalogs, which the ticket does not ask for.

**Answer:** Approved. It is an existing seam, the highest stable public one, and a single seam covers every acceptance criterion and numbered rule. No alternative seam set is viable: `Catalog` is the only class that owns the books, and no caller of the new method exists yet.

# Operator decisions for LOCAL-1 (execute stage)

No human operator was available. Each question below was decided from the ticket and the approved spec alone, taking the skill's default or recommended option and never widening scope.

## 1. Lint and type-check gates for a repository with none configured (step 8)

**Question:** The repository configures no Java linter, formatter or separate type checker. What do the lint and type-check gates run, and is there a formatter to apply before each commit?

**Answer:** The type check compiles every main and test source file with `javac --release 21` against the project's test classpath. Lint is the same compile with `-Xlint:all,-serial -Werror`, so any compiler lint warning fails it. The `serial` category is left out because the existing exception classes already raise that warning and the change does not touch them. Both compile into their own scratch folders under the review directory so they cannot clash with the Maven test run that is going on at the same time. No formatter is configured, so none was run; the new code follows the surrounding style by hand. No tool or configuration was added to the repository.

## 2. Red gate refused by a path mismatch in its command file (step 5)

**Question:** The first red gate run exited non-zero with "the output left out an expected new test file". The new tests did fail (compilation stopped because `findByAuthor` did not exist), and Maven named the test file by its absolute path, but the command file listed it as a relative path, and the gate only accepts an exact match. Should the stage stop, or should the command file be corrected and the gate run again?

**Answer:** Correct the command file and run the gate again. The skill escalates when the new tests pass without an implementation, which did not happen here. The fault was in the command file, not in the tests or the code. The tests were not changed. The first run's command and result are kept as `red-command-attempt-1.json` and `red-gate-<test-commit>-attempt-1.json`, and both red results are evidence in the review packet. The second run, which lists the absolute path, passed.

## 3. Green gate output naming the test file (step 8)

**Question:** A passing Maven run prints test class names, not file paths, so the green gate cannot see the new test file named. How should the green command show that the file was part of the run?

**Answer:** Run the full suite with `mvn -o -B clean test -Dmaven.compiler.verbose=true`. The clean forces the test file to be recompiled, and javac's verbose output names it by absolute path, while Surefire's lines show `CatalogTest` ran with every test passing. The suite and the tests are unchanged.

## 4. An extra ordering test beyond the spec's literal fixtures (step 4)

**Question:** The spec's ordering scenarios use titles that sort the same with or without case, so a case-sensitive title sort would pass them. Should the test writer add a test that tells the two apart?

**Answer:** Yes, one test under the existing requirement "ordered by title compared ignoring case": "apple tree" must come before "Banana Split". It adds no behaviour; it only checks a rule the approved spec already states.

## 5. Model routing for the test writer and implementer (steps 4 and 6)

**Question:** The model catalogue has no entry for this session's model, so the standard tier does not resolve. Which model does the work?

**Answer:** Under this benchmark's fixed routing, every tier resolves to this session's model, `claude-opus-5-5-high`, which is the only model recorded in `.delivery/routing/model-inventory.json`. The implementation selection printed `sonnet` (standard tier) from the draft's `medium` complexity signal; that was not re-judged.
