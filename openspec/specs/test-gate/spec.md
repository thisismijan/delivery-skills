# test-gate

## Purpose

Binds red and green test gates to expected proven test paths and fails closed when that evidence is missing.

## Requirements

### Requirement: Gates fail closed without expected tests
A red or green gate SHALL fail when no expected test paths are given.

#### Scenario: No expected paths on a red gate
- **WHEN** a red gate is evaluated with an empty expected test path list
- **THEN** the gate does not pass and the reason says no expected tests were given

#### Scenario: No expected paths on a green gate
- **WHEN** a green gate is evaluated with an empty expected test path list
- **THEN** the gate does not pass and the reason says no expected tests were given

### Requirement: Expected tests are proven by exact path
A gate SHALL treat an expected test as run only when the command output holds
one of these as an exact path token: its normalized path, its absolute path
under the gate's working directory, or, for a file under `src/test/java` or
`src/test/kotlin`, its fully qualified class name.

#### Scenario: Similar basename does not prove the test ran
- **WHEN** the output mentions `other/sample.test.ts` or `sample.test.ts.bak` and the expected test is `sample.test.ts`
- **THEN** the gate does not pass

#### Scenario: Exact path proves the test ran
- **WHEN** the output names the expected path exactly
- **THEN** the gate treats the expected test as run

#### Scenario: A JVM test named by its class
- **WHEN** Maven reports `com.example.library.CatalogTest` and the expected test is `src/test/java/com/example/library/CatalogTest.java`
- **THEN** the gate treats the expected test as run

#### Scenario: An absolute path outside the working directory
- **WHEN** the gate runs in `/repo` and the output names only `/other/tests/test_fx.py` for the expected `tests/test_fx.py`
- **THEN** the gate does not pass

### Requirement: Gate evidence is bound to the proven state
Each gate result SHALL carry evidence of the commit, argv, cwd, normalized expected test paths, and a content hash for each expected test file. Reusing that evidence SHALL be rejected when any of them no longer matches the current state.

#### Scenario: Matching evidence is accepted
- **WHEN** the recorded evidence equals the current commit, argv, cwd, expected paths, and test hashes
- **THEN** reuse is accepted

#### Scenario: Code changed after the gate
- **WHEN** the current commit differs from the recorded commit
- **THEN** reuse is rejected

#### Scenario: Command changed after the gate
- **WHEN** the current argv or cwd differs from the recorded one
- **THEN** reuse is rejected

#### Scenario: Test contents changed after the gate
- **WHEN** an expected test file's current hash differs from the recorded hash, or the expected path set differs
- **THEN** reuse is rejected

### Requirement: Untested behaviour is pinned before it changes

Before writing a change's tests, `/execute` SHALL list the existing source
files the plan names that no test references. When there are any, the test
writer SHALL first write tests that pin their current behaviour. Those tests
SHALL pass on the current code and be committed before the change's tests.
When every planned file is already referenced, no characterization pass SHALL
run.

#### Scenario: A change to a file no test references

- **GIVEN** a change whose plan names `src/ui/button.ts`, which no test references
- **WHEN** `/execute` writes tests
- **THEN** characterization tests of its current behaviour pass the green gate and are committed first

#### Scenario: Behaviour already covered

- **GIVEN** a change whose plan names only files a test references
- **WHEN** tests are written
- **THEN** no characterization pass runs

#### Scenario: New files only

- **GIVEN** a change whose plan names a file that does not exist yet
- **WHEN** the check runs
- **THEN** that file is not listed

### Requirement: The characterization heuristic can be measured

`characterize-measure.ts` SHALL classify each planned file of each archived
change by comparing the reference check's answer with whether the change's
surviving lines ran under test. It SHALL report false covers, needless passes,
the covered line share, and skipped files, and SHALL change no rule.

#### Scenario: A named file whose new lines never ran

- **GIVEN** an archived change that added a line to `src/fee.ts`, a test that imports `src/fee.ts`, and coverage showing that line never ran
- **WHEN** the measurement runs
- **THEN** `src/fee.ts` is reported as a false cover

#### Scenario: A file with no surviving lines

- **GIVEN** an archived change whose lines were all rewritten later
- **WHEN** the measurement runs
- **THEN** the file is counted as skipped

### Requirement: Yellow-zone files get a characterization pass

When the main checkout holds `.delivery/zones`, the characterization check
SHALL list each referenced planned file in a yellow zone as pinned with the
reason `yellow zone`, and SHALL exit 3. `/execute` SHALL pin it before the
change's tests. Without a map, the check SHALL be unchanged.

#### Scenario: A referenced file in a yellow zone

- **GIVEN** a planned file in a yellow zone that a test references
- **WHEN** the check runs
- **THEN** the file is listed with the reason `yellow zone` and the command exits 3

#### Scenario: No zone map

- **GIVEN** no zone map
- **WHEN** the check runs
- **THEN** the result is unchanged

### Requirement: A gate can keep its full report in a file

With `--out <report.json>`, the test gate SHALL write the same full report it
prints without the flag to that file, and SHALL print only a summary: the
report path, the verdict, the exit code, the output length, and an excerpt of
the failure lines and the end of the run. Its exit code SHALL be unchanged.

#### Scenario: Red gate with --out

- **WHEN** a red gate runs with `--out`
- **THEN** the file holds the full report with its evidence and output, and the printed summary holds no full output

### Requirement: The red gate requires tests that loaded

The red gate SHALL refuse a run whose output shows that a test file failed to
import or compile, whatever the exit code, because no assertion in it ran. It
SHALL recognise this for pytest, javac under Maven or Gradle, bun, jest,
vitest, go, and cargo. A passing run SHALL still be refused as passing.

#### Scenario: A pytest collection error

- **WHEN** pytest exits 2 after `ERROR collecting tests/test_discounts.py`
- **THEN** the red gate refuses with kind `did-not-load`

#### Scenario: Collection errors hidden behind a flag

- **WHEN** pytest exits 1 with a collection error and a failed test
- **THEN** the red gate refuses with kind `did-not-load`

#### Scenario: A compile failure that exits 1

- **WHEN** Maven exits 1 with `COMPILATION ERROR` naming the new test file
- **THEN** the red gate refuses with kind `did-not-load`

#### Scenario: A failed assertion about a SyntaxError

- **WHEN** a loaded bun test fails an assertion that expected a `SyntaxError`
- **THEN** the red gate is satisfied

### Requirement: Every red gate verdict names its kind

A red gate verdict SHALL carry a `kind`: `satisfied`, `no-expected-tests`,
`timed-out`, `passed-without-implementation`, `did-not-load`,
`unexpected-exit`, `unnamed`, or `no-assertion`. A green gate verdict SHALL
carry none.

#### Scenario: Tests that pass with no implementation

- **WHEN** the red command exits 0
- **THEN** the verdict is refused with kind `passed-without-implementation`

#### Scenario: A satisfied gate

- **WHEN** the named new tests load, run, and fail on an assertion
- **THEN** the verdict is satisfied with kind `satisfied`

### Requirement: A test that did not load gets one scaffold round

When the first red gate of a change refuses with `did-not-load`, `/execute`
SHALL send the gate's excerpt back to the test writer once. The test writer
SHALL declare the interface its tests call, each body only raising
not-implemented, without changing an assertion. `/execute` SHALL run the red
gate again. Any other refusal, or a second `did-not-load`, SHALL stop and
escalate.

#### Scenario: Tests importing a module that does not exist yet

- **GIVEN** new tests that import a function the change introduces
- **WHEN** the first red gate refuses them with `did-not-load`
- **THEN** the test writer adds a not-implemented scaffold and the red gate runs again

#### Scenario: Still not loading after the scaffold

- **WHEN** the second red gate also refuses with `did-not-load`
- **THEN** the run stops and escalates

### Requirement: Changes are classified by test archetype

`characterize.ts` SHALL deterministically classify a change plan into one or
more test archetypes (`differential`, `property-based`, `end-to-end`, or the
default `example-unit`), returning structured recommendations with rationale,
matched signals, and verification checklist items. Existing `characterize.ts
check` output fields, untested-file pinning, yellow-zone pinning, and exit
codes SHALL remain backward compatible.

#### Scenario: Migration or behavior-preserving refactor selects differential archetype

- **GIVEN** a change plan describing a migration, replacement, or behavior-preserving refactor
- **WHEN** test-archetype classification evaluates the change
- **THEN** it selects `differential` and requires capturing baseline outputs on representative real inputs before edits and comparing them after edits

#### Scenario: Invariant-heavy module selects property-based archetype

- **GIVEN** a change plan touching a parser, serializer, state machine, router, scheduler, normalizer, matcher, or policy or guard evaluator
- **WHEN** test-archetype classification evaluates the change
- **THEN** it selects `property-based` with invariant verification guidance that uses existing or built-in deterministic generators without auto-installing third-party libraries

#### Scenario: User-facing or contract surface selects end-to-end archetype

- **GIVEN** a change plan declaring a user-facing flow or public API or CLI contract surface
- **WHEN** test-archetype classification evaluates the change
- **THEN** it selects `end-to-end` requiring the real entry point to be exercised on happy path and expected failure cases

#### Scenario: Combined change signals select multiple archetypes in priority order

- **GIVEN** a change plan describing a behavior-preserving refactor of a parser module
- **WHEN** test-archetype classification evaluates the change
- **THEN** it returns both `differential` and `property-based` recommendations with `differential` as primary

#### Scenario: Ordinary feature change keeps backward-compatible characterization

- **GIVEN** an ordinary feature change with no migration, invariant-heavy module, or top-level contract surface signals
- **WHEN** `characterize.ts archetypes` and `characterize.ts check` run
- **THEN** archetype classification returns `example-unit` and `characterize.ts check` preserves existing untested-file and yellow-zone pinning output fields and exit codes

### Requirement: Draft records and test-writer enforces declared test archetypes

`/draft` SHALL classify test archetypes during spec authoring and persist the
selected archetype, rationale, and verification checklist in `design.md` and
the change's spec scenarios. `test-writer` SHALL honor the declared test
archetype from `design.md` and `tasks.md` without auto-installing third-party
property-testing libraries.

#### Scenario: Draft records selected test archetypes in design and tasks

- **GIVEN** `/draft` is authoring a change for a migration, invariant-heavy module, or user-visible contract surface
- **WHEN** test seam decision and OpenSpec authoring run
- **THEN** `/draft` runs `characterize.ts archetypes` and records the differential baseline comparison, property-based invariants, or end-to-end entry-point scenarios in `design.md` and spec scenarios

#### Scenario: Test writer enforces declared test archetypes

- **GIVEN** an approved change whose `design.md` declares a `differential`, `property-based`, or `end-to-end` test archetype
- **WHEN** `test-writer` writes tests for the change
- **THEN** it captures pre-edit baseline fixtures for `differential`, writes invariant assertions across varied inputs using existing or built-in generators for `property-based`, and exercises real public entry points for `end-to-end`
