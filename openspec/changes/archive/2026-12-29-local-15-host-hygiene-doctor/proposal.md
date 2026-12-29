# Proposal: Add host-agnostic sandbox, allow-rule, and secret-read hygiene checks to doctor

## Why

Teams run `/delivery` across Claude Code, Cursor, and Codex, including cloud and remote agent sessions where repository-local hooks do not load. Overly broad shell allow rules (such as `Bash(git push *)`, `Bash(rm *)`, `Bash(curl *)`, or `Bash(*)`), disabled host-native OS sandboxes, and gitignored secret files (such as `.env` or `*.pem`) without read-deny rules expose machines and credentials silently unless `/delivery doctor` surfaces them. Operators need read-only, host-agnostic hygiene checks that surface these gaps as advisory setup items without blocking mutating stages, editing user settings, or ever reading secret file contents.

## What Changes

- Add a read-only, host-agnostic hygiene auditing module at `factory/scripts/hygiene-audit.ts` with comprehensive unit and fixture tests in `factory/scripts/hygiene-audit.test.ts`.
- Audit four advisory hygiene dimensions across Claude Code, Cursor, and Codex configurations (honoring existing env overrides `CLAUDE_SETTINGS_FILE`, `CLAUDE_CONFIG_DIR`, `CURSOR_SETTINGS_FILE`, `CURSOR_HOOKS_FILE`, `CURSOR_HOME`, `CODEX_CONFIG_FILE`, `CODEX_HOOKS_FILE`, `CODEX_HOME`, plus standard user and repo paths when present):
  1. **Overly broad shell allow rules:** Detect overly broad shell approval patterns (`Bash(git push *)`, `Bash(rm *)`, `Bash(curl *)`, `Bash(*)`, `Bash(sudo *)`, wildcard shell approvals, `--dangerously-skip-permissions`, and Codex `approval_policy = "never"` outside an active sandbox) while emitting only sanitized canonical pattern labels and never printing secret values.
  2. **Host-native OS sandbox status (Tier 1):** Report whether configured/active hosts enable native OS sandboxing (Claude `sandbox.enabled`, Codex `sandbox_mode`, Cursor sandbox config) as an advisory layer complementing Tier-2 container isolation (`sandbox-run.ts`).
  3. **Gitignored secret-file read-deny coverage:** List gitignored filenames via safe argv git (`safeGit`) without ever opening or reading secret files, check secret-like paths (`.env`, `.env.*` excluding `.env.example`/`.env.sample`/`.env.template`/`.env.dist`/`.env.defaults`, `*.pem`, `*.key`, `credentials.json`, `secrets.*`, `.npmrc`, `.netrc`) against host read-deny rules, and check home-directory key deny hygiene (`~/.ssh/*`, `~/.aws/*`).
  4. **Cloud / remote session hook blind spot:** Detect cloud/remote session environment signals (`CURSOR_CLOUD_AGENT`, `CLAUDE_CODE_REMOTE`, `CODEX_REMOTE`, `CI`, `DELIVERY_REMOTE_SESSION`, and CI/cloud flags) using variable names only, and emit an advisory notice pointing to forge default-branch protection and `CODEOWNERS` as the deterministic backstop.
- Wire the four advisory hygiene checks into `factory/scripts/doctor.ts` (`runDoctor` and exported `hygieneDoctorChecks`) with `required: false` so they appear under `Needs setup` or `Ready now` without changing `readOnlyReady`, `fullLifecycleReady`, or `doctor.ts` exit codes, and add integration tests in `factory/scripts/doctor.test.ts`.

## Capabilities

### New Capabilities

- `host-hygiene-doctor`: Read-only, host-agnostic hygiene checks integrated into `/delivery doctor` covering shell allow rules, Tier-1 host-native OS sandboxes, gitignored secret-file read-deny rules, and cloud/remote session hook blind spots.

### Modified Capabilities

- None.

## Impact

- Adds `factory/scripts/hygiene-audit.ts` and `factory/scripts/hygiene-audit.test.ts`.
- Updates `factory/scripts/doctor.ts` and `factory/scripts/doctor.test.ts`.
- Adds OpenSpec change artifacts under `openspec/changes/local-15-host-hygiene-doctor/`.
- Zero new runtime dependencies (uses built-in `Bun.TOML.parse` and `safeGit`) and zero changes to `doctorReadiness` blocking semantics or exit codes.

## Out of Scope

- Automatically editing user home directory or repository host configuration files.
- Replacing Tier-2 Docker or Podman worker container isolation (`sandbox-run.ts`).
- Checking remote forge default-branch protection or repository `CODEOWNERS` coverage (covered separately by LOCAL-16).
- Turning advisory hygiene checks into hard blockers for read-only or mutating stages.
