# Design: Host-agnostic sandbox, allow-rule, and secret-read hygiene checks in doctor

## Architecture

1. **Read-only host configuration discovery (`factory/scripts/hygiene-audit.ts`):**
   - Discover existing configuration files for Claude (`claude`), Cursor (`cursor`), and Codex (`codex`) without failing when a host is absent or when an optional file is missing or malformed.
   - Honor existing environment overrides for hermetic isolation and operator customization:
     - Claude: `CLAUDE_SETTINGS_FILE` (overrides user settings), `CLAUDE_CONFIG_DIR` (overrides `~/.claude`), plus repo `.claude/settings.json` and `.claude/settings.local.json`.
     - Cursor: `CURSOR_SETTINGS_FILE` (overrides user settings), `CURSOR_HOOKS_FILE` (overrides user hooks), `CURSOR_HOME` (overrides `~/.cursor`), plus repo `.cursor/cli.json`, `.cursor/settings.json`, `.cursor/sandbox.json`, and `.cursor/hooks.json`.
     - Codex: `CODEX_CONFIG_FILE` (overrides user config), `CODEX_HOOKS_FILE` (overrides user hooks), `CODEX_HOME` (overrides `~/.codex`), plus repo `.codex/config.toml`, `.codex/config.json`, and `.codex/hooks.json`.
   - When `home` is empty (`""`), never resolve home-relative config paths against `cwd`.
   - Parse JSON via `JSON.parse` and TOML via built-in `Bun.TOML.parse`. Never echo raw config contents or `env` blocks in diagnostics or error messages.

2. **Four advisory hygiene checks (`runHygieneAudit` & `hygieneDoctorChecks`):**
   - **Check 1 — Broad shell allow rules (`auditBroadAllowRules`):**
     - Inspects `permissions.allow`, `allowedCommands`, `commandAllowlist`, `permissions.defaultMode`, `dangerouslySkipPermissions`, `allowDangerouslySkipPermissions`, `yoloMode`, `autoRun`, and Codex `approval_policy` (flagging `approval_policy = "never"` when native sandbox is not active).
     - Maps every detected risk to a fixed category (`unrestricted-shell`, `git-push`, `destructive-shell`, `network-shell`, `privilege-escalation`, `bypass-permissions`, `unrestricted-approval`) and a canonical sanitized `patternLabel` (never emitting raw rule arguments that could hold embedded tokens or secrets).
   - **Check 2 — Host-native OS sandbox status (`auditNativeSandbox`):**
     - Evaluates Tier-1 native OS sandbox status across every host with discovered config files plus the active host (`runtime?.adapter` or `DELIVERY_HOST`):
       - Claude: `sandbox.enabled` (boolean; repo settings override user settings).
       - Codex: `sandbox_mode` / `sandboxMode` / `sandbox.mode` (`read-only` or `workspace-write` -> enabled; `danger-full-access`/`none`/`off`/`disabled` or `sandbox.enabled === false` -> disabled).
       - Cursor: `sandbox.enabled`, `sandbox`, `sandboxMode`, `sandbox.mode`, or `terminalSandbox`.
     - Reports advisory `Needs setup` when disabled or unconfigured, explicitly noting that host-native OS sandboxing (Tier 1) complements Tier-2 container isolation (`sandbox-run.ts`).
   - **Check 3 — Gitignored secret-file read-deny hygiene (`auditSecretReadHygiene`):**
     - Lists gitignored untracked files via `safeGit(cwd, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])` when inside a git repository. Never opens, stats contents of, or reads any gitignored file.
     - Filters filenames matching secret-like patterns: `.env`, `.env.*` (excluding `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `credentials.json`, `*.credentials.json`, `secrets.*` (excluding example/sample/template), `.npmrc`, `.netrc`.
     - Extracts read-deny rules (`Read(...)`, `FileRead(...)`, `denyRead`, `readDeny`, `deny_read`, `read_deny`, `blockedReadPaths`) across discovered host configs and matches them with a linear glob matcher against both discovered gitignored secret filenames and home key paths (`~/.ssh/*`, `~/.aws/*`).
     - Reports uncovered relative filenames and missing home key deny rules as advisory `Needs setup`.
   - **Check 4 — Cloud / remote session hook blind spot (`auditRemoteSessionBlindSpot`):**
     - Inspects truthy cloud/remote session environment variables (`CURSOR_CLOUD_AGENT`, `CLAUDE_CODE_REMOTE`, `CODEX_REMOTE`, `DELIVERY_REMOTE_SESSION`, `CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `CODESPACES`, `CLOUD_SHELL`) and records variable names only (never values).
     - Emits an advisory `Needs setup` check when running in a remote/cloud session, warning that repository-local hooks may not load and directing operators to forge default-branch protection and `CODEOWNERS` as the deterministic backstop.

3. **Doctor integration (`factory/scripts/doctor.ts`):**
   - `hygieneDoctorChecks` converts the `HygieneAuditReport` into four `DoctorCheck` rows, all with `required: false`:
     - `Host allow-rule hygiene`
     - `Host native OS sandbox`
     - `Secret-file read-deny hygiene`
     - `Remote session hook coverage`
   - Because `doctorReadiness` only gates `readOnlyReady` on `check.required` and `fullLifecycleReady` on `Bun runtime`, `Mutation guard`, and `Constitution skew`, advisory hygiene checks never block mutating stages and never change `doctor.ts` exit codes.

## Test Seams

1. **Hygiene audit unit & fixture seam (`factory/scripts/hygiene-audit.test.ts`):**
   - *Catches:* Broad allow-rule classification and sanitization across Claude, Cursor, and Codex; Codex `approval_policy = "never"` inside vs outside sandbox; Tier-1 OS sandbox enabled/disabled/unconfigured across all three hosts; gitignored `.env` canary secret protection (including `0o000` unreadable file proving file is never opened and canary never appears in output); `.env.example` exclusion; read-deny rule coverage for repo secret files and `~/.ssh/*` / `~/.aws/*`; remote/cloud env detection without echoing env values; graceful handling of missing or malformed configs and empty `HOME`.
   - *Misses:* Host-specific UI settings stored outside JSON/TOML config files (for example encrypted OS keychains or IDE SQLite settings).
2. **Doctor integration seam (`factory/scripts/doctor.test.ts`):**
   - *Catches:* End-to-end `runDoctor` integration producing advisory `Needs setup` items for hygiene gaps while keeping `readOnlyReady`, `fullLifecycleReady`, and existing doctor checks 100% green and secret-free.

## Rejected Alternatives

- **Making hygiene gaps fail `doctor.ts` or block mutating stages:** Rejected because hygiene posture is explicitly advisory (Option B) and existing installations without native OS sandboxes or home key deny rules must remain runnable.
- **Inspecting `.env` or secret files for secret-like key names:** Rejected because reading secret files violates the strict read-only metadata invariant and risks leaking credentials in logs or crash traces.
- **Adding a third-party TOML parser dependency:** Rejected because Bun natively provides `Bun.TOML.parse` with full TOML v1.0 support and zero added dependencies.
