## 1. Tests

- [x] 1.1 Add unit and cross-protocol subprocess tests in `factory/scripts/stop-verify.test.ts` covering interactive no-op gating, worker and remote env activation, `.delivery/toolchain.json` priority and `scripts/check.sh` fallback, non-executable `scripts/check.sh` and missing-checks no-op, timeout handling, attempts 1..3 exit-2 / host-protocol blocking with 8 KiB UTF-8-safe truncation (including multi-byte characters), attempt 4 counter reset + non-blocking exit `0` notice, counter reset on pass, `stop_hook_active` / `loop_count` loop prevention, clean worktree state storage, and Claude/Codex/Cursor protocol formatting.
- [x] 1.2 Add stop-hook merge, verification, and installer tests to `factory/scripts/claude-settings.test.ts`, `factory/scripts/codex-settings.test.ts`, and `factory/scripts/cursor-settings.test.ts`.
- [x] 1.3 Add optional `stop.verify` capability and adapter template contract tests to `factory/scripts/adapter-contract.test.ts` and `factory/scripts/runtime-manifest.test.ts`.

## 2. Implementation

- [x] 2.1 Implement `factory/scripts/stop-verify.ts` with Option B session gating, `.delivery/toolchain.json` and `scripts/check.sh` discovery, safe argv execution with timeout, UTF-8-safe 8 KiB truncation, deterministic out-of-worktree 3-retry state tracking, `stop_hook_active` / `loop_count` handling, and Claude/Codex/Cursor protocol formatting.
- [x] 2.2 Add additive stop-hook wiring in `adapters/claude-code/settings.json`, `adapters/claude-desktop/settings.json`, `adapters/codex/hooks.json`, `adapters/cursor/hooks.json`, `factory/scripts/claude-settings.ts`, `factory/scripts/codex-settings.ts`, and `factory/scripts/cursor-settings.ts`.
- [x] 2.3 Register optional `stop.verify` capability in `factory/scripts/adapter-contract.ts`, `factory/scripts/runtime-manifest.ts`, and `adapters/{claude-code,claude-desktop,codex,cursor}/adapter.json`.
- [x] 2.4 Run full local verification (`cd factory && bun run check`, targeted and contract test suites, `bun run test:skills`, `skill-quality.ts check`, `verify-change.ts`, `plan-drift.ts`), complete self-review, push branch, and open MR.
