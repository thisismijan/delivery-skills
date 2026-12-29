# Proposal: Ingest default-branch `REVIEW.md` into `/code-review-max` and `/mr-review`

## Why

Repositories carry domain-specific review expectations, failure definitions, skip lists, and recurring gotchas that generic review lenses cannot infer alone. Reading `REVIEW.md` strictly from the repository's default branch applies those rules consistently during Stage 3 dual review while preventing a merge request from editing `REVIEW.md` to weaken its own review criteria.

## What Changes

- Add a shared, provider- and host-agnostic helper `factory/scripts/review-rules.ts` (with colocated tests in `factory/scripts/review-rules.test.ts`) that resolves the repository's default branch ref safely and reads `REVIEW.md` strictly from the git tree at `<default-branch>:REVIEW.md` — never from the working tree or the merge request head branch.
- Bound loaded `REVIEW.md` content cleanly (default 16 KiB at UTF-8 boundaries with explicit `truncated: boolean`), report absence cleanly (`present: false`, exit 0), optionally report whether `--head` modified `REVIEW.md` without reading the branch's version, fail closed on invalid repos or unsafe/unresolvable refs, and provide a markdown formatter (`format` / `--markdown`) with untrusted-repo-policy framing and explicit precedence for `SDLC-CONSTITUTION.md`, severity/evidence rules, and the five-nit cap.
- Wire `review-rules.ts` into `skills/code-review-max/SKILL.md` (and `skills/code-review-max/reference/local-mode.md`) during review brief preparation (`brief.md`) and into `skills/mr-review/SKILL.md` during Stage 3 finding consolidation while preserving existing nit-cap, confidence, and evidence rules.

## Capabilities

### New Capabilities

- `review-rules`: Safe, default-branch-only ingestion and bounded markdown formatting of repository `REVIEW.md` review guidance for Stage 3 dual review.

### Modified Capabilities

- `review-lens-coverage`: Include bounded default-branch `REVIEW.md` guidance in the immutable review brief consumed by lenses and consolidated by `/mr-review`.

## Impact

- Adds `factory/scripts/review-rules.ts` and `factory/scripts/review-rules.test.ts`.
- Updates `skills/code-review-max/SKILL.md`, `skills/code-review-max/reference/review-rules.md`, `skills/code-review-max/reference/local-mode.md`, and `skills/mr-review/SKILL.md` while keeping all skill files within existing size ceilings.
- Fully provider- and host-agnostic; uses only local git object inspection through `safe-git.ts`.

## Out of Scope

- Mining past merged changes or reverts to seed `REVIEW.md`.
- Treating a missing `REVIEW.md` as a blocking gate failure.
- Editing `REVIEW.md` during code review.
