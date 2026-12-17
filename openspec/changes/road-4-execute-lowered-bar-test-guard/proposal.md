# Proposal: Enforce deterministic lowered-bar and assertion-deletion guard in `/execute`

## Why

The 8-model delivery benchmark (`benchmarks/delivery-2026-11-24/README.md`) exposed a concrete safety gap: an implementer model deleted existing assertions in a Java test file and still passed the green test gate. Although `factory/scripts/diff-scan.ts` already detects `loweredBar` signals (`deleted-test`, `skipped-test`, `removed-assertions`, `lowered-threshold`, `suppression`, `stub`), `/execute` never runs a deterministic gate on those signals before holdout review. Enforcing a fail-closed `bar-guard.ts` check in `/execute` Step 9 catches weakened tests mechanically before spending a frontier holdout call or opening a draft MR.

## What Changes

- Add `factory/scripts/bar-guard.ts` wrapping `diff-scan.ts` to inspect `<default-branch>..HEAD` for any `loweredBar` hit (`deleted-test`, `skipped-test`, `removed-assertions`, `lowered-threshold`, `suppression`, `stub`) across the branch diff.
- Allow explicitly justified exceptions only when the exact `<kind>` and `<path>` are declared in an approved spec exemption block (`### Bar exemptions` in `<changeDir>/design.md`), failing closed on undeclared hits or unreasoned entries.
- Wire `bar-guard.ts` into `/execute` Step 9 (before Step 10 holdout review) so any undeclared lowered-bar hit routes back to the implementer fix budget (or stops + escalates when budget is exhausted), preventing weakened tests from ever reaching holdout or a draft MR.
- Expand `diff-scan.ts` assertion-removal patterns to cover JUnit/AssertJ (`assertEquals`, `assertThrows`, `assertThat`), pytest (`assert`, `pytest.raises`), Go (`t.Fatal`, `t.Error`, `require.`, `assert.`), and JS/TS (`expect(`, `assert.`).

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `test-gate`: Add deterministic pre-holdout lowered-bar guard preventing undeclared test deletion, skipped tests, removed assertions, lowered thresholds, or lint/type suppressions during `/execute`.
- `diff-surface-scan`: Broaden multi-language assertion-removal detection across TypeScript, Python, Java, and Go test files.

## Impact

- Adds `factory/scripts/bar-guard.ts` + tests, extends `factory/scripts/diff-scan.ts`, and adds one gate command to `skills/execute/SKILL.md` (Step 9) with failure routing in `skills/execute/reference/execution-edge-cases.md`.
- Zero new runtime dependencies and negligible execution cost (single `git diff` scan).
- Directly enforces SDLC Constitution Commandment #5 (`independent-expectations`) and #7 (`fail-closed`).

## Out of Scope

- Mutation testing across full test suites (tracked as an optional future enhancement).
- Changing how `review-scope.ts` or `release-readiness.md` already consume `diff-scan.ts`'s `loweredBar` field.
