# Design: Add host-agnostic stop-verification hook across adapters

## Context

Autonomous workers across Claude Code, Claude Desktop, Codex, and Cursor can conclude a turn and stop with failing lint, typecheck, or unit tests. The pack already has a portable hook pattern (`factory/scripts/commit-guard.ts` with `--protocol claude|cursor|codex`, per-host hook templates under `adapters/*/`, and additive settings installers under `factory/scripts/{claude,codex,cursor}-settings.ts`) and a repo-neutral toolchain descriptor (`factory/scripts/toolchain-profile.ts` writing `.delivery/toolchain.json`).

No stop-verification runner or stop hook wiring currently exists.

## Goals / Non-Goals

**Goals:**
- Run fast repository checks automatically before autonomous or remote workers stop, across Claude Code, Claude Desktop, Codex, and Cursor.
- Never interrupt or slow down normal local interactive sessions where neither `DELIVERY_WORKER_JOURNAL` nor a remote verification signal is active (Option B posture).
- Discover checks deterministically from `.delivery/toolchain.json` first and executable `scripts/check.sh` second, exiting cleanly as a no-op when neither provides checks.
- Bound failure feedback strictly to 8 KiB (8,192 UTF-8 bytes) without corrupting multi-byte characters.
- Enforce a hard 3-retry ceiling per session/worktree so a persistently failing check stops cleanly on the 4th consecutive failure after clearing the retry counter and emitting a non-blocking notice.
- Keep retry state outside the git worktree so verification never leaves dirty tracked or untracked files.
- Keep all existing `PreToolUse` mutation-guard checks, installers, and doctor tests 100% backward-compatible.

**Non-Goals:**
- Running slow CI-only test suites inside the stop hook.
- Modifying `factory/scripts/commit-guard.ts`, `factory/scripts/doctor.ts`, or any `PreToolUse` rule.
- Inventing stop hooks on hosts that do not expose a stop lifecycle event.

## Decisions

### Decision 1: Option B session gating via host-agnostic environment signals

`isStopVerificationActive(env)` returns `true` only when at least one of the following signals is active:
- `DELIVERY_WORKER_JOURNAL` is set to a non-empty, non-whitespace string, OR
- Any remote verification flag is truthy (`"1"` or `"true"`, case-insensitive): `DELIVERY_REMOTE_VERIFY`, `CLAUDE_CODE_REMOTE`, `CURSOR_CLOUD_AGENT`, or `CODEX_REMOTE`.

When inactive, `stop-verify.ts` exits `0` immediately (emitting `{}` for Cursor protocol and empty stdout/stderr for Claude/Codex) without discovering or running any checks.

### Decision 2: Priority check discovery without mutating formatters

Starting from the hook payload's `cwd` (or `workspace_roots[0]`, falling back to `process.cwd()`), `findRepoRoot` locates the nearest ancestor containing `.delivery/toolchain.json`, executable `scripts/check.sh`, or `.git`.

1. **`.delivery/toolchain.json`**: If present as a regular (non-symlink) file, parse and validate against `ToolchainProfileSchema`. When `detected: true`, extract fast checks from top-level overrides or `primary ?? packages[0]` in fail-fast order:
   - `lint` (`lintArgv`)
   - `typecheck` (`typecheckArgv`)
   - `test` (`testAllArgv`)
   `formatArgv` is intentionally skipped because formatters mutate files. Each command executes with `cwd = pkg.cwd === "." ? repoRoot : resolve(repoRoot, pkg.cwd)` via direct `Bun.spawn(argv)` (no shell interpolation) and a bounded timeout (`DELIVERY_STOP_VERIFY_TIMEOUT_MS`, default 120s). If `.delivery/toolchain.json` exists but is malformed JSON or invalid schema, fail closed with a structured failure naming `.delivery/toolchain.json` (subject to the same 3-retry ceiling).
2. **`scripts/check.sh`**: If `.delivery/toolchain.json` is absent or yields no checks (`detected: false`), check whether `<repoRoot>/scripts/check.sh` is a regular, non-symlink executable file (`X_OK`). If so, execute `[checkScript]` in `repoRoot`.
3. **No-op**: If neither source provides executable checks, clear any stale state and exit `0` cleanly.

### Decision 3: Deterministic out-of-worktree retry state and 3-attempt ceiling

State files are stored under `${DELIVERY_STOP_VERIFY_STATE_DIR ?? join(tmpdir(), "delivery-stop-verify")}/<sha256(repoRoot + "\0" + sessionKey).slice(0, 16)>.json`, written atomically (`tmp` + `rename`, mode `0o600`). `sessionKey` is derived from `payload.session_id`, `payload.conversation_id`, `env.DELIVERY_WORKER_JOURNAL`, or `"default"`. Storing state in temp storage ensures stop verification never leaves dirty tracked or untracked files in any repository.

- Checks run on every stop attempt (including attempt 4 so a worker whose 3rd-retry fix actually passed exits cleanly without a false failure notice).
- **On PASS**: unlink the state file and exit `0` cleanly.
- **On FAIL**: compute `priorAttempts = Math.max(persistedAttempts, payloadLoopCount)` and `attempt = priorAttempts + 1`.
  - If `attempt <= 3` AND state persistence succeeds (or `!stopHookActive`): persist `{ attempts: attempt, lastCheck, updatedAt }` and signal the host protocol to continue fixing with failure feedback bounded to `<= 8192` UTF-8 bytes.
  - If `attempt > 3` (attempt 4+) OR (`stopHookActive && stateWriteFailed`): unlink the state file, emit a non-blocking notice naming the failing check and bounded failure summary, and exit `0` so the session stops cleanly without infinite loops.

### Decision 4: Cross-host stop hook protocols (`claude`, `codex`, `cursor`)

| Outcome | `--protocol claude` / `--protocol codex` | `--protocol cursor` |
|---|---|---|
| No-op / Pass | exit `0`, empty stdout/stderr | exit `0`, stdout `{}` |
| Fail (attempts 1..3) | exit `2`, bounded failure on stderr (`<= 8192` UTF-8 bytes) | exit `0`, stdout `{"followup_message":"..."}` (`<= 8192` UTF-8 bytes) |
| Fail (attempt 4+, cap hit) | exit `0`, stdout `{"systemMessage":"..."}` (`<= 8192` UTF-8 bytes) | exit `0`, stdout `{"user_message":"..."}` (`<= 8192` UTF-8 bytes, no `followup_message`) |

`truncateUtf8Bytes(text, maxBytes)` walks UTF-8 boundaries cleanly without splitting surrogate pairs or multi-byte code points and appends a truncation indicator while guaranteeing `Buffer.byteLength(result, "utf8") <= maxBytes`.

### Decision 5: Additive adapter wiring and optional `stop.verify` capability

- Add `merge*StopHook`, `*StopHookCommand`, and `*ContainStopHook` helpers to `claude-settings.ts`, `codex-settings.ts`, and `cursor-settings.ts`, keeping existing `merge*MutationHook` and `*ContainGuard` functions backward-compatible for `PreToolUse`-only callers and `doctor.ts`.
- Wire `install*MutationHook` to merge and verify the additive stop hook alongside the mutation guard.
- Add `Stop` to `adapters/claude-code/settings.json`, `adapters/claude-desktop/settings.json`, `adapters/codex/hooks.json`, and `stop` to `adapters/cursor/hooks.json`.
- Register optional capability `"stop.verify"` in `OPTIONAL_ADAPTER_CAPABILITY_IDS` (`adapter-contract.ts`) and `OPTIONAL_CAPABILITY_IDS` (`runtime-manifest.ts`), and advertise `{ "id": "stop.verify", "available": true, "mode": "native", "invocation": "scripts/stop-verify.ts" }` in the four host `adapters/*/adapter.json` manifests.

## Test seams

- **Seam A, unit & subprocess tests (`factory/scripts/stop-verify.test.ts`)**: Interactive no-op, worker and remote env gating, `.delivery/toolchain.json` priority and `scripts/check.sh` fallback, non-executable `scripts/check.sh` no-op, missing checks no-op, timeout handling, attempts 1..3 block + 8 KiB UTF-8-safe truncation (including multi-byte characters), attempt 4 counter reset + non-blocking exit `0` notice, counter reset on pass, `stop_hook_active` / `loop_count` loop prevention, no dirty worktree files, and Claude/Codex/Cursor protocol formatting.
- **Seam B, adapter settings & store hook tests**: `claude-settings.test.ts`, `codex-settings.test.ts`, `cursor-settings.test.ts`, `cursor-store-hook.test.ts`.
- **Seam C, manifest & contract tests**: `adapter-contract.test.ts`, `runtime-manifest.test.ts`, `workflow-contracts.test.ts`, `doctor.test.ts`, `install-hosts.test.ts`.
