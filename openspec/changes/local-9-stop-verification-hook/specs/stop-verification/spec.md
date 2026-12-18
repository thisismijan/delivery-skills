# Specification: stop-verification

## Purpose

Verify fast repository checks automatically before autonomous or remote workers stop across supported host adapters, returning bounded failure feedback for up to three consecutive attempts while keeping interactive local sessions uninterrupted.

## ADDED Requirements

### Requirement: Option B session gating keeps interactive sessions unaffected
The stop-verification hook SHALL run repository checks only when autonomous worker or remote execution context is active (`DELIVERY_WORKER_JOURNAL` is set and non-empty, or a remote verification signal such as `DELIVERY_REMOTE_VERIFY=1`, `CLAUDE_CODE_REMOTE=true`, `CURSOR_CLOUD_AGENT=1`, or `CODEX_REMOTE=1` is active). In local interactive sessions without those signals, the hook SHALL exit cleanly with status `0` without discovering or executing repository checks.

#### Scenario: Interactive local session exits cleanly without running checks
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is unset or empty and no remote verification flag is active
- **WHEN** `stop-verify.ts` runs for Claude, Codex, or Cursor protocols
- **THEN** no repository check command executes
- **AND** the process exits `0` without blocking stop

#### Scenario: Worker or remote session activates stop verification
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is set to a non-empty path OR one of `DELIVERY_REMOTE_VERIFY=1`, `CLAUDE_CODE_REMOTE=true`, `CURSOR_CLOUD_AGENT=1`, `CODEX_REMOTE=1` is set
- **WHEN** `stop-verify.ts` runs
- **THEN** the hook discovers and executes configured fast repository checks

### Requirement: Priority check discovery runs fast repository checks safely
The stop-verification hook SHALL discover fast checks in priority order: (1) `lintArgv`, `typecheckArgv`, and `testAllArgv` from `.delivery/toolchain.json` (skipping mutating `formatArgv`), or (2) an executable `scripts/check.sh` in the repository root. Commands SHALL execute with direct argv arrays and a bounded timeout. If neither source provides checks, the hook SHALL exit cleanly (`0`) as a no-op.

#### Scenario: Fast checks from .delivery/toolchain.json take priority over scripts/check.sh
- **GIVEN** a repository with a valid `.delivery/toolchain.json` declaring detected fast checks and also an executable `scripts/check.sh`
- **WHEN** `stop-verify.ts` runs in an active worker or remote session
- **THEN** it executes the fast checks from `.delivery/toolchain.json` in fail-fast order (`lint`, `typecheck`, `test`) and does not run `formatArgv`

#### Scenario: Executable scripts/check.sh runs when .delivery/toolchain.json has no checks
- **GIVEN** a repository without `.delivery/toolchain.json` (or with `detected: false`) and with an executable `scripts/check.sh`
- **WHEN** `stop-verify.ts` runs in an active worker or remote session
- **THEN** it executes `scripts/check.sh`

#### Scenario: Missing checks or non-executable scripts/check.sh exits cleanly as a no-op
- **GIVEN** a repository with neither `.delivery/toolchain.json` fast checks nor an executable `scripts/check.sh`
- **WHEN** `stop-verify.ts` runs in an active worker or remote session
- **THEN** it exits `0` cleanly without blocking

### Requirement: Bounded failure feedback and 3-retry ceiling prevent infinite loops
When fast checks fail on consecutive attempts 1 through 3, the stop-verification hook SHALL increment a deterministic session/worktree retry counter stored outside the git working tree, bound failure output to at most 8,192 UTF-8 bytes without corrupting multi-byte characters, and signal the active host protocol (`claude`/`codex`: stderr + exit `2`; `cursor`: JSON `{"followup_message": "..."}` + exit `0`) to continue fixing. When checks pass, the hook SHALL clear the retry counter and exit `0`. When checks fail on attempt 4 (exceeding 3 retries) or when host `loop_count`/`stop_hook_active` indicates the cap is exhausted, the hook SHALL clear the retry counter, emit a non-blocking notice naming the failing check and bounded summary, and exit `0` so the session stops cleanly.

#### Scenario: Attempts 1 to 3 block stopping with 8 KiB bounded UTF-8 feedback
- **GIVEN** an active worker or remote session where a fast check fails with more than 8,192 bytes of UTF-8 output (including multi-byte characters)
- **WHEN** `stop-verify.ts` runs on attempts 1, 2, and 3
- **THEN** `--protocol claude` and `--protocol codex` write the failure reason bounded to `<= 8192` UTF-8 bytes to stderr and exit with code `2`
- **AND** `--protocol cursor` writes valid JSON with `followup_message` bounded to `<= 8192` UTF-8 bytes to stdout and exits `0`
- **AND** no tracked or untracked state files are written inside the git working tree

#### Scenario: Attempt 4 resets retry counter and stops cleanly with a non-blocking notice
- **GIVEN** the same session has failed stop verification on 3 consecutive attempts
- **WHEN** `stop-verify.ts` runs on attempt 4 and checks still fail
- **THEN** the retry counter is cleared
- **AND** the hook emits a non-blocking notice naming the failing check and bounded summary (`claude`/`codex`: JSON `systemMessage` on stdout; `cursor`: JSON `user_message` on stdout without `followup_message`)
- **AND** the process exits `0` so the session stops cleanly

#### Scenario: Passing checks clear the retry counter and allow clean stop
- **GIVEN** a session with prior recorded failure attempts
- **WHEN** checks pass on a subsequent stop attempt
- **THEN** the retry counter is cleared and the hook exits `0` without a failure notice

### Requirement: Host adapters wire stop verification additively without breaking PreToolUse guards
Host adapters that expose a stop hook lifecycle event (`claude-code`, `claude-desktop`, `codex`, `cursor`) SHALL include additive stop-verification wiring in their hook templates, settings installers, and optional `stop.verify` runtime capability declarations while preserving backward compatibility of existing `PreToolUse` mutation-guard checks.

#### Scenario: Adapter templates and settings installers merge stop hooks idempotently
- **WHEN** `claude-settings.ts`, `codex-settings.ts`, or `cursor-settings.ts` installs hooks
- **THEN** the host hook file contains both the existing `PreToolUse` mutation guard and the additive `Stop` / `stop` hook targeting `stop-verify.ts` with the host's protocol
- **AND** existing `PreToolUse`-only verification functions (`claudeSettingsContainGuard`, `codexHooksContainGuard`, `cursorHooksContainGuard`) continue to pass for files containing the mutation guard
