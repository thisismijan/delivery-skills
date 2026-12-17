# Spec Delta

## Purpose

Make `diff-scan.ts`'s `loweredBar` detections an enforced deterministic gate during `/execute` Step 9 so weakened or deleted tests are blocked before holdout review or draft MR creation.

## ADDED Requirements

### Requirement: Pre-holdout lowered-bar guard in `/execute`
`factory/scripts/bar-guard.ts` SHALL scan `<default-branch>...HEAD` for `loweredBar` hits (`deleted-test`, `skipped-test`, `removed-assertions`, `lowered-threshold`, `suppression`, `stub`) and SHALL exit `3` on any undeclared hit, blocking `/execute` from proceeding to holdout review or opening a draft MR.

#### Scenario: Deleting existing assertions in a Java, Python, Go, or TypeScript test file fails closed
- **GIVEN** a branch diff that removes existing assertions (`assertEquals`, `assert`, `expect(`, or `t.Fatal`) from an existing test file without replacing them and without a pre-approved exemption
- **WHEN** `bar-guard.ts` runs in `/execute` Step 9
- **THEN** it exits `3` and writes a JSON report naming `removed-assertions` and the affected test file

#### Scenario: Refactoring a test that replaces assertions in place passes
- **GIVEN** a branch diff that refactors a test file while maintaining or increasing the number of assertions and introducing no skipped tests, suppressions, or stubs
- **WHEN** `bar-guard.ts` runs
- **THEN** it exits `0` with zero undeclared `loweredBar` hits

#### Scenario: Pre-approved exemption in spec design allows an intentional test removal
- **GIVEN** `<changeDir>/design.md` already contained a valid `### Bar exemptions` entry for `deleted-test tests/legacy.test.ts: replaces retired endpoint` before implementation commits began
- **WHEN** `bar-guard.ts` runs on a diff deleting `tests/legacy.test.ts`
- **THEN** it exits `0` and records the matched exemption in its report

#### Scenario: Implementer self-exempting in `design.md` during build is refused
- **GIVEN** an implementation commit both deletes a test assertion and adds a new `### Bar exemptions` entry to `<changeDir>/design.md` that was not present at the spec commit
- **WHEN** `bar-guard.ts` evaluates exemptions against the spec baseline
- **THEN** it rejects the newly added exemption and exits `3`
