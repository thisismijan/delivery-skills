## 1. Tests

- [x] 1.1 Add unit tests in `factory/scripts/worktree-guard.test.ts` covering refused and allowed variants of `git clean`, `git stash`, `git checkout`, and `git restore` (including combined flags, wrappers, chains, quotes, and aliases).
- [x] 1.2 Add unit tests in `factory/scripts/worktree-guard.test.ts` covering worker edit locks when `DELIVERY_WORKER_JOURNAL` is set: harness/hook/host-settings denials, `.delivery/locked-tests.json` self-protection, `DELIVERY_LOCKED_TEST_PATHS` (colon, newline, JSON array, globs) and `.delivery/locked-tests.json` denials, path traversal (`../`) and symlink escape prevention, `apply_patch` multi-file extraction, normal worker source edits allowed, interactive non-worker edits unaffected, and fail-closed malformed worker payloads.
- [x] 1.3 Add cross-protocol subprocess tests in `factory/scripts/worktree-guard.test.ts` verifying Claude, Cursor, and Codex protocols refuse irreversible git commands and worker edit-lock violations while allowing safe commands and interactive edits.
- [x] 1.4 Update adapter settings and contract tests (`claude-settings.test.ts`, `codex-settings.test.ts`, `doctor.test.ts`, `workflow-contracts.test.ts`) to cover the file-edit `PreToolUse` hook matcher.

## 2. Implementation

- [x] 2.1 Implement irreversible local worktree-destruction checks (`git clean`, `git stash`, `git checkout`, `git restore`) in `factory/scripts/commit-guard.ts`.
- [x] 2.2 Implement worker-scoped edit locks (`DELIVERY_WORKER_JOURNAL`, harness/hook/settings patterns, `DELIVERY_LOCKED_TEST_PATHS`, `.delivery/locked-tests.json`, path normalization, and fail-closed handling) in `factory/scripts/commit-guard.ts`.
- [x] 2.3 Wire file-edit `PreToolUse` matchers in `factory/scripts/claude-settings.ts`, `factory/scripts/codex-settings.ts`, `adapters/claude-code/settings.json`, `adapters/claude-desktop/settings.json`, and `adapters/codex/hooks.json`.
- [x] 2.4 Validate OpenSpec artifacts with `verify-change.ts`, run `bun run check` and full test suites, and complete self-review on the full diff.
