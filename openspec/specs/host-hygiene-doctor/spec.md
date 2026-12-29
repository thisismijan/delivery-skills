# host-hygiene-doctor

## Purpose

Define read-only, host-agnostic hygiene checks integrated into `/delivery doctor` covering overly broad shell allow rules, host-native OS sandbox status, gitignored secret-file read-deny coverage, and cloud/remote session hook blind spots.

## Requirements

### Requirement: Broad shell allow-rule and dangerous approval hygiene check

`/delivery doctor` SHALL audit discovered Claude Code, Cursor, and Codex configuration files read-only (honoring `CLAUDE_SETTINGS_FILE`, `CLAUDE_CONFIG_DIR`, `CURSOR_SETTINGS_FILE`, `CURSOR_HOOKS_FILE`, `CURSOR_HOME`, `CODEX_CONFIG_FILE`, `CODEX_HOOKS_FILE`, `CODEX_HOME`, plus standard user and repository config paths when present) for overly broad shell allow rules and dangerous approval settings (`Bash(git push *)`, `Bash(rm *)`, `Bash(curl *)`, `Bash(*)`, `Bash(sudo *)`, wildcard unrestricted shell approval, `--dangerously-skip-permissions`, `permissions.defaultMode: "bypassPermissions"`, and Codex `approval_policy = "never"` outside an active sandbox). Findings SHALL be reported as advisory `Needs setup` items (`required: false`) using sanitized canonical pattern labels without ever printing raw secret strings, config `env` values, or blocking mutating stages.

#### Scenario: Broad shell allow rules across Claude, Cursor, and Codex report advisory items without leaking secrets

- **GIVEN** Claude, Cursor, or Codex configuration fixtures containing overly broad shell allow rules (such as `Bash(git push *)`, `Bash(curl *)`, `Bash(*)`, or `approval_policy = "never"` outside a sandbox)
- **WHEN** `runHygieneAudit` or `/delivery doctor` runs
- **THEN** it reports an advisory `Needs setup` item (`required: false`) naming each host and sanitized pattern label
- **AND** no raw secret values or env values appear in the output
- **AND** `readOnlyReady` and `fullLifecycleReady` remain unblocked

### Requirement: Host-native OS sandbox status check (Tier 1)

`/delivery doctor` SHALL inspect configured and active hosts for native OS sandbox settings (Claude `sandbox.enabled`, Codex `sandbox_mode`, Cursor sandbox config) without failing when a host is not installed. When a configured or active host has native OS sandboxing disabled or unconfigured, doctor SHALL report an advisory `Needs setup` item (`required: false`) noting that host-native OS sandboxing (Tier 1) complements Tier-2 container isolation (`sandbox-run.ts`).

#### Scenario: Disabled or unconfigured native OS sandbox reports advisory setup referencing Tier-2 sandbox

- **GIVEN** a Claude config with `sandbox.enabled: false`, a Codex config with `sandbox_mode = "danger-full-access"` or unset, or a Cursor config without sandbox enabled
- **WHEN** `runHygieneAudit` or `/delivery doctor` runs
- **THEN** it reports an advisory `Needs setup` item naming each host gap and noting it complements Tier-2 container isolation (`sandbox-run.ts`)
- **AND** when all configured/active hosts have native OS sandboxing enabled, the check reports `Ready now`

### Requirement: Gitignored secret-file read-deny hygiene check without opening secret files

`/delivery doctor` SHALL list gitignored untracked files using safe argv git (`safeGit`) without ever opening or reading any secret file contents. It SHALL identify secret-like filenames (`.env`, `.env.*` excluding `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, and `.env.defaults`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `credentials.json`, `secrets.*`, `.npmrc`, `.netrc`), check whether host read-deny rules cover those filenames, and check whether host read-deny rules cover `~/.ssh/*` and `~/.aws/*`. Uncovered filenames and missing home key deny rules SHALL be reported as advisory `Needs setup` items (`required: false`).

#### Scenario: Uncovered gitignored .env with canary secret is flagged without reading or echoing its contents

- **GIVEN** a git repository with a gitignored `.env` containing a canary secret string (`CANARY_SUPER_SECRET_12345`), a gitignored `.env.example`, and host configs lacking a matching read-deny rule
- **WHEN** `runHygieneAudit` or `/delivery doctor` runs
- **THEN** `.env` is reported as uncovered in an advisory `Needs setup` item
- **AND** `.env.example` is ignored cleanly
- **AND** the file is never opened and `CANARY_SUPER_SECRET_12345` never appears anywhere in the output

#### Scenario: Covered secret files and home key paths report clean hygiene

- **GIVEN** a git repository with a gitignored `.env` and host configuration read-deny rules covering `.env*`, `~/.ssh/*`, and `~/.aws/*`
- **WHEN** `runHygieneAudit` or `/delivery doctor` runs
- **THEN** no uncovered secret-file gap or missing home-key deny gap is reported

### Requirement: Cloud and remote session hook blind spot notice

`/delivery doctor` SHALL detect cloud or remote execution environments via known environment variable signals (`CURSOR_CLOUD_AGENT`, `CLAUDE_CODE_REMOTE`, `CODEX_REMOTE`, `DELIVERY_REMOTE_SESSION`, `CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `CODESPACES`, `CLOUD_SHELL`) without echoing their values. When running in a remote or cloud session, doctor SHALL emit an advisory `Needs setup` item (`required: false`) warning that repository-local hooks may not load and directing operators to forge default-branch protection and `CODEOWNERS` as the deterministic backstop.

#### Scenario: Remote or cloud environment reports repo-hook blind spot pointing to forge backstop

- **GIVEN** an environment with `CURSOR_CLOUD_AGENT=1`, `CLAUDE_CODE_REMOTE=1`, `CODEX_REMOTE=1`, `CI=true`, or `DELIVERY_REMOTE_SESSION=1`
- **WHEN** `runHygieneAudit` or `/delivery doctor` runs
- **THEN** it reports an advisory `Needs setup` item naming the detected signal variable(s) without printing their values
- **AND** the detail warns that repository-local hooks may not load and points to forge default-branch protection and `CODEOWNERS` as the deterministic backstop
