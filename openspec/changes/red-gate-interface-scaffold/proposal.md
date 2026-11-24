## Why

The 24 November delivery benchmark ran 96 changes through `/execute`. The red
gate stopped five of them for good: three Claude Opus 5.5 Python runs, one
GPT-5.6 Terra Python run, and one GPT-5.6 Sol Java run. In every case the new
tests could not import or compile, because the code they call did not exist
yet.

Replaying the 132 red gate reports committed with the benchmark showed that the gate was also
inconsistent:

- It accepted 30 Java runs whose tests did not compile, 16 TypeScript runs
  whose imports failed, and 5 Python runs that ignored collection errors with
  `--continue-on-collection-errors`. None of those proved that an assertion
  failed.
- It refused a pytest collection error only because pytest exits 2 for one.
- It refused three Java runs whose assertions really failed, because Maven
  names a test by its class, not its file path.

## What Changes

- The red gate refuses tests that did not load, whatever the exit code, for
  pytest, javac with Maven or Gradle, bun, jest, vitest, go, and cargo.
- Every red gate verdict carries a `kind` naming why it passed or refused.
- An expected test also counts as named by its absolute path under the gate's
  working directory, or by its fully qualified class name for a JVM test.
- The test writer declares the interface its tests call, each body only
  raising not-implemented, so the tests load and fail on their assertions.
- `/execute` answers a `did-not-load` refusal once, by sending the gate output
  back to the test writer. Every other refusal still stops the run.
- The implementer replaces the scaffold, and the holdout reviewer treats a
  remaining not-implemented body as a gap.

Re-run from their approved drafts on the fixed skill, all five stopped runs
passed the red gate first time, were approved, and passed all 80 hidden tests.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `test-gate`: the red gate requires loaded tests, reports a verdict kind, and
  recognises more ways a runner names a test. `/execute` gets one scaffold
  round.

## Impact

`factory/scripts/test-gate.ts` and its tests, the test-writer, implementer,
and holdout-reviewer briefs, `/execute` steps 4 and 5, the address-comments red
gate note, `CONVENTIONS.md`, the ticket-to-MR failure table, and
`docs/reference.md`. `mutation-proof.ts` evaluates a mutation with the same red
gate, so a mutation that only breaks compilation no longer counts as proof.
