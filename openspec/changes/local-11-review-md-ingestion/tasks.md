## 1. Tests

- [x] 1.1 Prove default-branch `REVIEW.md` is loaded strictly from the default branch while MR-branch and working-tree edits are ignored, and `--head` reports `branchModifiedReviewMd: true`.
- [x] 1.2 Prove absence of `REVIEW.md` on the default branch (both absent everywhere and added only on a feature branch) returns `present: false` with exit 0.
- [x] 1.3 Prove oversized `REVIEW.md` is bounded to 16 KiB (or `--max-bytes`) on a UTF-8 boundary with `truncated: true`, and markdown formatting wraps content safely with untrusted-policy framing and precedence notice.
- [x] 1.4 Prove unsafe ref injection, invalid repository root, non-regular/binary `REVIEW.md`, and missing default branch ref fail closed with non-zero exit and `{ ok: false, reason }`.
- [x] 1.5 Prove `skills/code-review-max/SKILL.md` and `skills/mr-review/SKILL.md` wire `review-rules.ts` while preserving generic-boundary, skill-quality, skill-size, and workflow contracts.

## 2. Implementation

- [x] 2.1 Implement `factory/scripts/review-rules.ts` (`loadReviewRules`, `formatReviewRulesSection`, CLI `load` and `format` subcommands) using `safeGitArgv`.
- [x] 2.2 Wire default-branch `REVIEW.md` ingestion into `skills/code-review-max/SKILL.md`, `skills/code-review-max/reference/local-mode.md`, and `skills/mr-review/SKILL.md`, updating `factory/skill-size-ceilings.json` if needed.
- [x] 2.3 Run full verification (`bun run check`, `bun run test:skills`, `bun test`, `verify-change.ts`) and self-review at pinned head.
