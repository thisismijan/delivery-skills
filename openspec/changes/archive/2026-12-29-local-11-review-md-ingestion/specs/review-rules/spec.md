# Spec Delta

## Purpose

Ingest repository-owned review rules from `REVIEW.md` strictly from the repository's default branch into Stage 3 dual review (`/code-review-max` and `/mr-review`) so domain criteria apply consistently without letting a merge request weaken its own review rules.

## ADDED Requirements

### Requirement: Default-branch-only `REVIEW.md` ingestion
`factory/scripts/review-rules.ts` SHALL resolve the repository's default branch ref safely (via explicit `--default-branch`, `refs/remotes/origin/HEAD`, or fallback to `origin/main`, `origin/master`, `main`, `master`) and SHALL read `REVIEW.md` strictly from the git object tree at `<default-branch>:REVIEW.md` using `safeGitArgv` without reading from the working tree or merge request head branch.

#### Scenario: Default-branch `REVIEW.md` is loaded while MR-branch and working-tree edits are ignored
- **GIVEN** a git repository whose default branch `main` contains `REVIEW.md` and a feature branch plus working tree that modify `REVIEW.md` to weaken rules
- **WHEN** `review-rules.ts load <repoRoot> --head HEAD` runs
- **THEN** it exits `0`, returns `{ ok: true, present: true, branchModifiedReviewMd: true }` with the exact default-branch `REVIEW.md` content and blob SHA, and never returns text from the feature branch or working tree

#### Scenario: Feature-branch-only `REVIEW.md` is ignored and absence reports cleanly
- **GIVEN** a git repository with no `REVIEW.md` on its default branch, whether absent everywhere or newly added on a feature branch
- **WHEN** `review-rules.ts load <repoRoot> --head HEAD` runs
- **THEN** it exits `0` with `{ ok: true, present: false, sha: null, content: "", truncated: false }` and does not fail review

#### Scenario: Oversized `REVIEW.md` is truncated cleanly at a UTF-8 boundary
- **GIVEN** a git repository whose default-branch `REVIEW.md` exceeds the byte limit (default 16 KiB)
- **WHEN** `review-rules.ts load <repoRoot>` runs
- **THEN** it exits `0` with `truncated: true`, `Buffer.byteLength(content, "utf8") <= maxBytes`, and valid UTF-8 output

### Requirement: Fail-closed ref and repository validation
`factory/scripts/review-rules.ts` SHALL fail closed with a non-zero exit code and `{ ok: false, reason }` when given an invalid repository root, an unsafe or option-like git ref (such as `--default-branch=--upload-pack=evil`), a non-regular `REVIEW.md` object (symlink, directory, or binary), or an unresolvable default branch ref.

#### Scenario: Unsafe ref injection and missing default branch fail closed
- **GIVEN** a caller passing `--default-branch=--upload-pack=evil`, an invalid repository path, or a repository with no matching default branch ref
- **WHEN** `review-rules.ts load` runs
- **THEN** it exits non-zero, returns `{ ok: false, reason }`, and executes no unsafe git flags

### Requirement: Stage 3 dual review brief and consolidation integration
`skills/code-review-max/SKILL.md` SHALL load default-branch `REVIEW.md` through `review-rules.ts` and embed its bounded markdown section in `brief.md` with untrusted-repo-policy framing when present, and `skills/mr-review/SKILL.md` SHALL consume that default-branch guidance during finding consolidation while preserving `SDLC-CONSTITUTION.md` precedence, evidence requirements, and the five-nit cap.

#### Scenario: Brief and consolidation preserve precedence, nit-cap, and evidence rules
- **GIVEN** the updated `skills/code-review-max/SKILL.md`, `skills/mr-review/SKILL.md`, and `formatReviewRulesSection` output
- **WHEN** Stage 3 dual review prepares `brief.md` and consolidates findings
- **THEN** default-branch `REVIEW.md` guidance is framed as untrusted repository policy data, missing `REVIEW.md` does not fail review, MR-branch edits are ignored, and `SDLC-CONSTITUTION.md`, evidence rules, and the five-nit cap take precedence on conflict
