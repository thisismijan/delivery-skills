# Design: Local working-tree and git-range mode for `/code-review-max`

## Architecture

1. **Local diff snapshotter (`factory/scripts/local-review.ts`, new):**
   - CLI: `bun "$FACTORY_ROOT/scripts/local-review.ts" snapshot <repoRoot> <--local | --range <base>..<head>>`.
   - Validates refs through `safeGitArgv` (rejecting option injection starting with `-`, shell metacharacters, or unresolved refs).
   - For `--range <base>..<head>`: resolves full 40-char SHAs for `<base>` and `<head>`, generates the exact `git diff <base>...<head>` patch and changed-file list (separating binary files), and computes `digest = sha256(patch)`.
   - For `--local`: captures `git diff HEAD` plus non-ignored untracked text files (rendered as unified added-file diffs, bounded against binary/oversized files) into one immutable `<repoRoot>/.review/local/working-tree-<short-digest>/diff.patch` and `snapshot.json`, so all parallel lenses and the adjudicator inspect the exact same frozen bytes even if the developer edits files mid-review.
   - Fails closed on an empty diff (`exit 0` with `empty: true` so the review reports `No reviewable local changes.`) and on unreadable/binary-overflow diffs (`exit 1`).
2. **Fan-out & diff-scan integration (`factory/scripts/diff-scan.ts`, `factory/scripts/review-fanout.ts`):**
   - Add `--patch <diff.patch>` input support to `diff-scan.ts` and `review-fanout.ts measure` / `paths` / `coverage` so local working-tree snapshots flow through the exact same surface classification, red-zone detection, and coverage verification as pinned SHA ranges.
3. **Skill routing (`skills/code-review-max/SKILL.md`, `skills/code-review-max/reference/local-mode.md`):**
   - Parse arguments: numeric `840` / `!840` follows the unchanged forge path; `--local` or `<base>..<head>` delegates to `reference/local-mode.md`.
   - Local mode skips `forge-provider.ts` calls and writes `.review/local/<slug>/max.md` with trailing marker `<!-- code-review-max:local=<slug> digest=<sha256> -->`. Because the marker is not `code-review-max:mr=<iid> head=<sha>`, `/mr-review` and Stage 4 release readiness automatically refuse it for forge changes.

## Dependencies & Ordering

- Independent; executes cleanly in Phase A.
- `ROAD-6` (`/delivery quick`) reuses local diff scanning and can optionally surface local review commands.

## Test Seams

1. **Snapshot seam (`snapshotLocalDiff` in `factory/scripts/local-review.ts`) against temporary git repos:**
   - *Catches:* Staged + unstaged + untracked text files in `--local`, commit range `<base>..<head>`, binary file separation, empty-diff handling, option-injection refusal, and deterministic SHA-256 digest.
   - *Misses:* LLM lens prose quality.
2. **Patch-based scan & coverage seam (`diff-scan.ts --patch`, `review-fanout.ts --patch`):**
   - *Catches:* Surface detection (Auth/Crypto/Data/Infra), `.delivery/zones` red-zone hits, and `Examined files:` coverage enforcement on working-tree patches without a commit SHA.
   - *Misses:* Forge API pagination.
3. **Stamp isolation seam (`stage3-readiness.test.ts` / `mr-review` stamp parser):**
   - *Catches:* Ensuring a `code-review-max:local=...` stamp is strictly rejected wherever a forge MR stamp `code-review-max:mr=<iid> head=<sha>` is required.

## Rejected Alternatives

- **Running lenses directly against live working-tree files without freezing a patch:** Rejected because any concurrent editor save invalidates line numbers and creates race conditions across parallel lenses.
- **Reusing the `code-review-max:mr=` stamp format with a dummy iid `0`:** Rejected because a dummy MR stamp risks accidentally satisfying downstream forge readiness checks.
