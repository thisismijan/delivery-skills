## 1. Tests

- [x] 1.1 Add unit and schema tests in `factory/scripts/forge-provider.test.ts` covering the read-only `recent-merged` operation (`limit` default 50, max 100, validation, `plan`, `normalize`, and read-only enforcement).
- [x] 1.2 Add provider parity tests in `factory/scripts/github-forge.test.ts` and `factory/scripts/gitlab-forge.test.ts` verifying identical normalized `recent-merged` output, revert detection, note extraction, limit capping, empty history, and read-only HTTP behavior.
- [x] 1.3 Add unit and CLI tests in `factory/scripts/retro-mine.test.ts` covering revert grouping, review-comment clustering (taxonomy + token overlap), bot/approval filtering, `occurrences >= 2` distinct-change threshold, fix-level ranking (`test`, `lint-rule`, `review-md`), source links, read-only guarantee, empty merged history, and fail-closed forge/input errors.
- [x] 1.4 Add skill contract tests in `skills/delivery/checks/delivery-specs.test.ts` verifying the cold-start branch in `skills/delivery/workflows/retro.md` preserves steps 1–12, stays generic-boundary clean, and stays within its size ceiling.

## 2. Implementation

- [x] 2.1 Implement the read-only `recent-merged` operation in `factory/scripts/forge-provider.ts`, `factory/scripts/mcp-normalize.ts`, `providers/github/github-forge.ts`, and `providers/gitlab/gitlab-forge.ts`, and document it in `factory/RUNTIME.md` and `docs/reference.md`.
- [x] 2.2 Implement `factory/scripts/retro-mine.ts` (library + CLI `mine <repoRoot> [--limit 50] [--input <normalized-json>]`).
- [x] 2.3 Update `skills/delivery/workflows/retro.md` with the cold-start mining branch while keeping it within its existing `factory/skill-size-ceilings.json` ceiling.
- [x] 2.4 Run full local verification (`bun run check`, `bun test`, `bun run test:skills`, `skill-size.ts check`, `skill-quality.ts check`, `verify-change.ts`, `plan-drift.ts`) and self-review.
