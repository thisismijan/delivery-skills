# Proposal: Local working-tree and git-range mode for `/code-review-max`

## Why

`/code-review-max` is one of the highest-value capabilities in the pack, combining diff-risk fan-out, read-only parallel lenses, coverage enforcement, and evidence-based adjudication. Today, however, `skills/code-review-max/SKILL.md` strictly requires a numeric forge change reference (`840` or `!840`) and fails closed without a forge provider. Engineers cannot run `/code-review-max` on a local branch or uncommitted working-tree diff before pushing, pushing them back to weaker ad-hoc prompts for everyday pre-push review.

## What Changes

- Add `factory/scripts/local-review.ts` to snapshot a deterministic local target — either `--local` (staged + unstaged working tree against `HEAD` or default branch, including untracked non-ignored files) or a commit range `<base>..<head>` — into `.review/local/<target-slug>/` with an immutable diff patch, changed-paths list, and content hash.
- Extend `skills/code-review-max/SKILL.md` (with on-demand details in `skills/code-review-max/reference/local-mode.md` to stay under the skill-size ceiling) to accept `--local` and `<base>..<head>` alongside numeric forge refs, reusing `diff-scan.ts`, `review-fanout.ts`, parallel read-only lenses, coverage checks, and adjudication.
- Keep local reviews strictly distinct from forge MR reviews: local output is stamped `<!-- code-review-max:local=<target-slug> digest=<sha256> -->` and can NEVER satisfy `/mr-review` or release readiness for a forge MR.

## Capabilities

### New Capabilities

- `local-code-review`: Pre-push multi-lens correctness review over local working-tree changes or local git commit ranges without requiring a forge provider or open merge request.

### Modified Capabilities

- `review-lens-coverage`: Support coverage and fan-out measurement from local diff snapshots as well as pinned forge SHAs.

## Impact

- Adds `factory/scripts/local-review.ts` + colocated unit tests, adds `skills/code-review-max/reference/local-mode.md`, and makes minimal pointer edits to `skills/code-review-max/SKILL.md`, `factory/scripts/diff-scan.ts`, and `factory/scripts/review-fanout.ts`.
- Zero forge credentials or network access required in local mode.
- Preserves strict separation from forge MR review stamps so `/mr-review` and Stage 4 release readiness still require a pinned forge head SHA.

## Out of Scope

- Publishing local review findings to a forge or tracker.
- Changing `/mr-review` to accept local working-tree diffs as a substitute for a pinned MR head.
