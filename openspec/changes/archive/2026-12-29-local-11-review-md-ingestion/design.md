# Design: Default-branch `REVIEW.md` ingestion for Stage 3 dual review

## Architecture

1. **Shared loader and formatter (`factory/scripts/review-rules.ts`, new):**
   - CLI:
     - `bun "${FACTORY_ROOT}/scripts/review-rules.ts" load <repoRoot> [--default-branch <ref>] [--head <ref>] [--max-bytes <n>] [--markdown]`
     - `bun "${FACTORY_ROOT}/scripts/review-rules.ts" format <repoRoot> [--default-branch <ref>] [--head <ref>] [--max-bytes <n>]`
   - All git calls run through `safeGit` / `safeGitArgv` (`git -c core.fsmonitor=false -c core.hooksPath=/dev/null ...`) with argv arrays and no shell interpolation.
   - **Ref validation and default-branch resolution:**
     - Strict allowlist validator rejects empty strings, whitespace, control characters, option-like `-` prefixes, `.` prefixes, `..`, `@{`, `//`, `.lock`, trailing `.` or `/`, and shell/revspec metacharacters before invoking git.
     - Explicit `--default-branch <ref>` must validate and resolve to a commit via `git rev-parse --verify --end-of-options <ref>^{commit}` without falling back to other refs.
     - Without `--default-branch`, resolution checks `git symbolic-ref --quiet refs/remotes/origin/HEAD` first, then falls back in order to `refs/remotes/origin/main`, `refs/remotes/origin/master`, `refs/heads/main`, and `refs/heads/master`. If none resolve, the loader fails closed with `{ ok: false, reason }` and exit code `1`.
   - **Default-branch-only tree read:**
     - Inspects `<defaultCommitSha>` with `git ls-tree <defaultCommitSha> -- REVIEW.md`.
     - If absent, returns `{ ok: true, present: false, ref, commitSha, sha: null, content: "", truncated: false }` with exit code `0`.
     - Rejects non-regular entries (symlinks `120000`, directories `040000`, submodules `160000`) and binary blobs containing NUL bytes (fail closed).
     - Reads regular blob bytes strictly by object ID (`git cat-file blob <blobSha>`) — never from the working tree or the target MR branch.
     - Truncates content cleanly at a valid UTF-8 byte boundary to `maxBytes` (default `16384` bytes / 16 KiB) with `truncated: true`.
   - **Optional branch-modification detection (`--head <ref>`):**
     - Validates and resolves `<headCommitSha>` and compares `REVIEW.md`'s tree entry at `<headCommitSha>` against `merge-base(<defaultCommitSha>, <headCommitSha>)` (or `<defaultCommitSha>` if histories are unrelated) using `ls-tree` metadata only, setting `branchModifiedReviewMd: boolean` without ever reading the branch's blob content.
   - **Bounded markdown formatter (`formatReviewRulesSection`):**
     - Emits a brief-ready section wrapped in a dynamic backtick fence (longer than any backtick run in `REVIEW.md`) so untrusted repo text cannot break out of the code fence.
     - Frames the rules explicitly as untrusted repository policy data, notes that branch and working-tree edits are ignored, notes truncation or branch modification when applicable, and states that `SDLC-CONSTITUTION.md`, severity and evidence rules, and the five-nit cap win on conflict.

2. **Stage 3 skill wiring (`skills/code-review-max/SKILL.md`, `skills/code-review-max/reference/review-rules.md`, `skills/code-review-max/reference/local-mode.md`, `skills/mr-review/SKILL.md`):**
   - `skills/code-review-max/SKILL.md` wires `scripts/review-rules.ts` and `reference/review-rules.md` into `<dir>/brief.md`, keeping detailed `load` / `format` steps in `skills/code-review-max/reference/review-rules.md` so existing skill-size ceilings remain untouched.
   - `skills/code-review-max/reference/local-mode.md` mirrors the same default-branch `REVIEW.md` step for local-mode briefs.
   - `skills/mr-review/SKILL.md` reads the default-branch `REVIEW.md` section from `<dir>/brief.md` (or loads it with `review-rules.ts`) during Phase 5 consolidation while preserving existing nit-cap, confidence, and evidence rules.

## Dependencies & Ordering

- Independent; no blocker work items.

## Test Seams

1. **Real git repository loader seam (`factory/scripts/review-rules.test.ts`):**
   - *Catches:* Reading strictly from default branch while ignoring MR-branch and working-tree edits, clean absence when `REVIEW.md` exists only on the feature branch or nowhere, `origin/HEAD` vs local branch fallback resolution, UTF-8-safe 16 KiB truncation, dynamic fence escaping, symlink/binary refusal, option-like ref injection refusal, invalid repo root refusal, and unresolvable default branch refusal.
   - *Misses:* Live LLM interpretation of arbitrary prose inside a repository's `REVIEW.md`.
2. **Stage 3 skill & boundary contract seam (`review-rules.test.ts`, `workflow-contracts.test.ts`, `generic-boundary.test.ts`, `skill-size.test.ts`, `skills/delivery/checks`):**
   - *Catches:* Missing `review-rules.ts` invocations in `code-review-max` or `mr-review`, weakened precedence over `SDLC-CONSTITUTION.md` / nit-cap / evidence rules, leaked host/forge/tracker names inside generic skills, or unrecorded skill-size ceiling drift.
   - *Misses:* Runtime prompt execution on external model providers.

## Rejected Alternatives

- **Reading `REVIEW.md` directly from the working tree (`readFileSync(join(repoRoot, "REVIEW.md"))`):** Rejected because a merge request checked out in the worktree could edit or delete `REVIEW.md` to weaken its own review criteria.
- **Using shell interpolation (`git show ...` via `sh -c`):** Rejected because unsafe branch names could inject git flags or shell commands; argv arrays via `safeGitArgv` plus strict ref validation eliminate both vectors.
- **Failing review when `REVIEW.md` is absent:** Rejected because most repositories do not yet maintain a `REVIEW.md`; absence must report cleanly and let default lenses run.
