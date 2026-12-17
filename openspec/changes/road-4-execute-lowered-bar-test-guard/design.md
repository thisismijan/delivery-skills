# Design: Enforce deterministic lowered-bar and assertion-deletion guard in `/execute`

## Architecture

1. **Multi-language assertion-removal patterns (`factory/scripts/diff-scan.ts`):**
   - Strengthen `removed-assertions` detection in test files so removing lines containing `expect(`, `assert`, `assertEquals`, `assertTrue`, `assertFalse`, `assertThrows`, `assertThat`, `pytest.raises`, `t.Error`, `t.Fatal`, or `require.` without a compensating assertion addition in the same hunk/file emits a `removed-assertions` `BarHit` naming the file and line count delta.
2. **Pre-holdout bar guard (`factory/scripts/bar-guard.ts`, new):**
   - CLI: `bun "$FACTORY_ROOT/scripts/bar-guard.ts" <repoRoot> <changeDir> <default-branch> HEAD [--out <report.json>]`.
   - Calls `scanDiff` from `factory/scripts/diff-scan.ts` on `<default-branch>...HEAD`.
   - Parses optional `### Bar exemptions` bullets in `<changeDir>/design.md` of the strict form `- <kind> <path>: <non-empty reason>`. Any malformed exemption line fails closed with exit 1.
   - Compares every `BarHit` against declared exemptions:
     - Zero undeclared hits -> writes report JSON, prints concise summary, exits `0`.
     - One or more undeclared hits -> writes report JSON naming each hit (`kind`, `path`, `detail`), prints remedy, exits `3` (distinct from exit `1` for unreadable evidence/config errors).
   - Never allows an implementer edit to `<changeDir>/design.md` after the spec commit to silently self-exempt: checks that `### Bar exemptions` existed at the spec base or requires operator escalation if exemptions were newly added during `/execute`.
3. **Execute Step 9 integration (`skills/execute/SKILL.md`, `skills/execute/reference/execution-edge-cases.md`):**
   - Run `bar-guard.ts` right alongside `plan-drift.ts` and `risk-zones.ts check-diff` in Step 9.
   - Exit `3` counts against the `maxFixAttempts` repair budget and routes back to the implementer with the `bar-guard.json` artifact as evidence (never permitting the implementer to add exemptions to `design.md`). Exhausted budget stops and escalates.

## Dependencies & Ordering

- Independent; runs cleanly in Phase A.
- `ROAD-6` (`/delivery quick`) directly reuses `bar-guard.ts` as one of its non-negotiable quality gates.

## Test Seams

1. **Diff-scan assertion detection seam (`scanPatch` in `factory/scripts/diff-scan.ts`):**
   - *Catches:* Deleted assertions in TypeScript, Python, Java (JUnit/AssertJ), and Go test files; refactoring an assertion in place (removed + added assertion) without false positives.
   - *Misses:* Semantic weakening where an assertion line stays present with a looser matcher not covered by threshold patterns (still caught by holdout review).
2. **Bar guard policy seam (`checkBarGuard` in `factory/scripts/bar-guard.ts`) on temporary git repos:**
   - *Catches:* Exit `0` on clean diff, exit `3` on undeclared `removed-assertions`/`skipped-test`/`deleted-test`/`suppression`, exit `0` when pre-declared in spec `design.md`, and fail-closed exit `3` when an implementer tries to add a self-exemption during build.
   - *Misses:* Host orchestration if a skill skips Step 9 (guarded by `workflow-contracts.test.ts` and `trajectory-check.ts`).

## Rejected Alternatives

- **Relying solely on the holdout reviewer to catch deleted assertions:** Rejected because the benchmark proved models can silently weaken tests, and wasting a frontier holdout pass on a mechanically detectable violation violates cost discipline and fail-closed determinism.
- **Blocking every deleted line in test files unconditionally:** Rejected because legitimate test refactoring rewrites assertions; counting net assertion drops per test file plus allowing pre-approved spec exemptions eliminates noisy false positives.
