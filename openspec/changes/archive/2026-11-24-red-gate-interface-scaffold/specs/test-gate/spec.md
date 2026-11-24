## ADDED Requirements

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

## MODIFIED Requirements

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
