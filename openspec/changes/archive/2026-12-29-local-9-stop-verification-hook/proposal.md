# Proposal: Add host-agnostic stop-verification hook across adapters

## Why

Autonomous workers can finish a turn and stop with failing lint, typecheck, or unit tests, leaving broken worktrees for the coordinator or operator to discover later. Without a shared stop-verification hook wired into host adapters, each host stops without validating fast repository checks, while naive retry hooks risk infinite loops or unwanted interruptions during normal interactive development.

## What Changes

- Add a host-agnostic stop-verification runner at `factory/scripts/stop-verify.ts`:
  - **Session gating (Option B):** Runs checks only when autonomous worker or remote execution context is active (`DELIVERY_WORKER_JOURNAL` is set and non-empty, or a remote verification signal such as `DELIVERY_REMOTE_VERIFY=1`, `CLAUDE_CODE_REMOTE=true`, `CURSOR_CLOUD_AGENT=1`, or `CODEX_REMOTE=1` is active). Local interactive sessions without those signals exit cleanly (`0`) without running any checks.
  - **Check discovery:** Discovers fast verification checks in priority order: (1) fast checks (`lintArgv`, `typecheckArgv`, `testAllArgv`) from `.delivery/toolchain.json` matching `ToolchainProfileSchema`, or (2) an executable `scripts/check.sh` in the repository root. If neither exists, exits cleanly (`0`) as a no-op.
  - **Bounded 3-retry ceiling:** Tracks consecutive stop-verification failures per session/worktree in a deterministic state file outside the repository working tree (never leaving dirty tracked or untracked files). On checks passing, clears the retry counter and exits cleanly (`0`). On failures for attempts 1 through 3, increments the retry counter, bounds failure output to 8 KiB (8,192 UTF-8 bytes without splitting multi-byte code points), and signals the host protocol (`claude`, `codex`, or `cursor`) to continue fixing. On attempt 4 (exceeding 3 retries), clears the retry counter, emits a non-blocking notice naming the failing check and bounded summary, and exits `0` so the session stops cleanly. Also honors host-supplied `stop_hook_active` and `loop_count` fields to prevent infinite recursive loops.
  - **Safe execution:** Runs checks with direct argv arrays and a configurable timeout so hung checks fail cleanly.
- Wire additive stop hooks into all host adapters that expose a stop lifecycle event:
  - `adapters/claude-code/settings.json` and `adapters/claude-desktop/settings.json` (`hooks.Stop` invoking `stop-verify.ts` with default Claude protocol)
  - `adapters/codex/hooks.json` (`hooks.Stop` invoking `stop-verify.ts --protocol codex`)
  - `adapters/cursor/hooks.json` (`hooks.stop` invoking `stop-verify.ts --protocol cursor`)
  - Additive merge, verification, and install helpers in `factory/scripts/claude-settings.ts`, `factory/scripts/codex-settings.ts`, and `factory/scripts/cursor-settings.ts` while keeping existing `PreToolUse` guard checks 100% backward-compatible.
- Declare optional `stop.verify` capability in `factory/scripts/adapter-contract.ts`, `factory/scripts/runtime-manifest.ts`, and the four host `adapters/*/adapter.json` manifests.

## Capabilities

### New Capabilities

- `stop-verification`: host-agnostic stop-verification runner with Option B worker/remote session gating, `.delivery/toolchain.json` and `scripts/check.sh` check discovery, 8 KiB UTF-8-safe bounded failure feedback, a 3-retry ceiling with clean exit on attempt 4, and cross-host protocol adapters (`claude`, `codex`, `cursor`).

## Impact

- Adds `factory/scripts/stop-verify.ts` and `factory/scripts/stop-verify.test.ts`.
- Updates `factory/scripts/claude-settings.ts`, `factory/scripts/codex-settings.ts`, `factory/scripts/cursor-settings.ts`, `factory/scripts/adapter-contract.ts`, and `factory/scripts/runtime-manifest.ts` alongside their unit tests.
- Updates `adapters/claude-code/settings.json`, `adapters/claude-code/adapter.json`, `adapters/claude-desktop/settings.json`, `adapters/claude-desktop/adapter.json`, `adapters/codex/hooks.json`, `adapters/codex/adapter.json`, `adapters/cursor/hooks.json`, and `adapters/cursor/adapter.json`.
- Records OpenSpec change artifacts under `openspec/changes/local-9-stop-verification-hook`.
- Out of scope: running slow CI-only suites inside the stop hook, changing `PreToolUse` mutation guard rules (`commit-guard.ts`), modifying `doctor.ts`, or inventing stop hooks on hosts without a stop event.
