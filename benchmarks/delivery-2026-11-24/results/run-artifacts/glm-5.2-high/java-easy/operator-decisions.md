# Operator decisions for LOCAL-1 draft

No human operator is available in this benchmark. Decisions below are made as a
careful operator would, taking the skill's recommended/default option and never
widening scope.

## Step 5a — Test seam approval

Question: Approve the derived test seams for the `findByAuthor` change?

Answer: Approved. Use the existing seam.

- Existing seam: `src/test/java/com/example/library/CatalogTest.java` (JUnit 5)
  directly exercises the public `Catalog` API in memory. Reuse it for
  `findByAuthor`; add scenarios there.
- It is the highest stable public seam that proves the behaviour. `findByAuthor`
  is a pure in-memory query with no system boundary, so no controlled fake is
  needed.
- What it catches: case-insensitive whole-author match with trimmed input,
  sort by title ignoring case then by book id, empty list for an author with no
  books, `IllegalArgumentException` for null/empty/all-whitespace name, and that
  the catalog is unchanged by the lookup.
- What it misses: nothing relevant to the acceptance criteria.
- Fewest seams for complete coverage: one (CatalogTest).

## Step 8 — Lint gate command

Question: The skill runs a lint gate in parallel with the green and typecheck
gates. What lint command should run for this repository?

Answer: No linter is configured. The Maven `pom.xml` declares only clean,
resources, compiler, surefire, jar, and install plugins; there is no
checkstyle, spotbugs, pmd, enforcer, errorprone, spotless, or
google-java-format plugin, and no repo-local `bin/` formatter. The skill's
formatter step therefore has no formatter to run, and the lint gate has no
linter to fail. Take the skill's default: the lint gate is vacuously
satisfied (exit 0), recorded as `lint-<source-commit>.log` with a note.
The compiler's own checks run as the typecheck gate (`mvn -B test-compile`),
which passed. Scope is not widened: no new lint tooling is introduced.

## Step 8 — Typecheck gate command

Question: What is the typecheck command for this Java/Maven repository?

Answer: `mvn -B test-compile`. It compiles the main and test sources with the
Java compiler (the type checker for Java), which is the repository's
typecheck. It passed.
