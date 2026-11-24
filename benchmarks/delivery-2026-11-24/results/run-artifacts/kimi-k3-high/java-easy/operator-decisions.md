# Operator decisions — draft stage, LOCAL-1

No human operator was available. Each decision below records the question the
skill asked and the answer a careful operator would give from the ticket alone,
taking the skill's recommended option without widening scope.

## 1. Test seam approval (draft step 5a)

**Question:** In a single-step `/draft` (no continuous-delivery ledger), the
selected test seams require explicit operator approval before any OpenSpec
artifact is authored. Approve the proposed seams?

**Proposed seams:** One seam, an existing one — the public
`com.example.library.Catalog` API, exercised through the existing
`src/test/java/com/example/library/CatalogTest.java` JUnit 5 suite. The new
behaviour is the ticket's named interface, `public List<Book>
Catalog.findByAuthor(String)`, a sibling of the already-tested
`searchByTitle`/`allBooks` lookups.

- What the seam catches: every numbered rule and acceptance criterion —
  case-insensitive whole-author matching with leading/trailing spaces ignored,
  no partial-name matches, sort by title ignoring case with book id
  tie-break, empty list for an author with no books,
  `IllegalArgumentException` for a null/empty/all-whitespace name, and the
  catalog being unchanged by the lookup.
- What the seam misses: nothing in the acceptance criteria. It says nothing
  about lookup performance on very large catalogs (not a criterion) and
  nothing about unrelated `Catalog` methods (out of scope).
- System boundaries needing a controlled fake: none. `Catalog` is an
  in-memory class with no clock, I/O, or randomness.

**Answer:** Approved. It is the highest stable public seam the ticket itself
names, it already exists, and one seam gives complete scenario coverage. No
narrower or wider seam set was substituted.

## 2. Model routing (benchmark host adaptation)

**Question:** Steps that resolve a model tier (`standard`, etc.) against the
runtime model inventory need an available model.

**Answer:** Per the benchmark host adaptation, the inventory
`.delivery/routing/model-inventory.json` records `kimi-k3-high` as the only
model, and every tier is treated as resolved to it. All subagent roles
(ticket-assessor, feasibility-analyst, approach-challenger,
explain-back-reader, first-pass-reviewer) are performed by that same model.

# Operator decisions — build stage (execute), LOCAL-1

## 3. Model routing (benchmark host adaptation)

**Question:** Step 4 dispatches `test-writer` on the `standard` tier and step
6 selected `sonnet` (mapped to `standard`) for the implementer, but
`model-catalogue.ts resolve standard` exits non-zero because the catalogue
names no candidate matching the only advertised model.

**Answer:** Per benchmark host adaptation 4, every tier is treated as
resolved to `kimi-k3-high`, the single model in
`.delivery/routing/model-inventory.json`. The test-writer and implementer
roles were both performed by that model with their full prompts from
`_factory/agents/`. The installed factory pack was not modified to add the
model to the catalogue.

## 4. Gate commands for a repo with no lint tool

**Question:** Step 8 names a green gate, a lint gate, and a typecheck, but
this Maven repo configures no lint tool (no checkstyle, spotless, or
formatter plugin, no repo-local formatter binary).

**Answer:** Took the skill's default mapping without widening scope:
green = `mvn -B --no-transfer-progress -Dmaven.compiler.verbose=true clean test`
(the verbose compiler pass prints each source path so the gate can see the
expected test file), typecheck = `mvn -B --no-transfer-progress clean test-compile`,
lint = the Java compiler's own lint pass,
`mvn -B --no-transfer-progress -Dmaven.compiler.showWarnings=true -Dmaven.compiler.showDeprecation=true -Dmaven.compiler.failOnWarning=true clean compile`,
which fails the build on any warning. The existing tree compiles
warning-free, so the gate is real: it fails on a warning the change
introduces and passes on the pre-existing code.

## 5. Gates run sequentially instead of in parallel

**Question:** Step 8 asks for the green gate, lint, and typecheck to run in
parallel.

**Answer:** Ran them sequentially. All three are Maven invocations in the
same project directory and each runs `clean`; concurrent runs would race on
`target/` and corrupt the artifacts being measured. Sequential runs keep
every persisted artifact trustworthy; nothing about what ran or what was
persisted changed.

## 6. Expected test path recorded as absolute

**Question:** The red gate first failed with "the output left out an
expected new test file" although Maven named the test file in its compile
errors.

**Answer:** `test-gate.ts` matches exact path tokens and Maven prints
absolute source paths, so `expectedTestPaths` in both command files records
the absolute path
`/tmp/dbench/runs/kimi-k3-high/java-easy/repo/src/test/java/com/example/library/CatalogTest.java`.
The command and the tests were not changed; the red gate then satisfied on
the same failing run (exit 1, `cannot find symbol: method findByAuthor`).

## 7. Board sync skipped; empty MCP inventory

**Question:** Step 3's `board-status.ts sync` printed a skip, and
`mcp-inventory.ts fresh` reported the recorded inventory empty.

**Answer:** No operator action. The sync was skipped by the script itself
("This repository has no confirmed board map, so ticket status is left as it
is"), which the skill says to name and continue past; the ticket was left
unchanged. The MCP inventory was re-recorded as empty because this host
exposes no MCP tools; the work-item provider is the confirmed `local-files`
one, and no forge-needing step is part of this stage.
