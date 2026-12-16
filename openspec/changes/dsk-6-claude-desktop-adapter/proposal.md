# Proposal: Claude Desktop host adapter for tiered read-only and local Code modes

## Why

The only Claude adapter assumes the Claude Code command line: it restarts a daemon, adds a Bun preload to the user's settings, and fails when its settings file is missing or unwritable in a way a desktop user cannot fix. Operators who use Claude Desktop in Chat or Cowork sessions have no local hook file at all, so they cannot install cleanly even though every read-only stage would work for them. Operators who use Claude Desktop Code have a hook file but no adapter or guide that names their setup. A dedicated adapter lets each group install without CLI assumptions and still reach full-lifecycle enforcement when a verified hook exists.

## What Changes

- Add a `claude-desktop` host adapter under `adapters/claude-desktop/` with its own manifest, installer wrapper, setup step, hook definition, and onboarding guide.
- Install the pack without any CLI daemon step and without the status-line preload. The adapter never adds a preload to `BUN_OPTIONS` (it only removes a stale one the CLI adapter wrote) and never calls the Claude CLI.
- When no local Code hook file exists, finish setup successfully on the `read-only` host profile. The manifest keeps the guard unenforced, so readiness diagnosis reports the read-only profile as ready and stage gating refuses mutating stages with a handoff brief.
- When a local Code hook file exists, add the denial hook to it additively, prove the installed guard script denies a refused command, verify the persisted hook, and record the enforcement evidence. The manifest then enforces the guard and the host classifies as `full-lifecycle`. A hook file that cannot be updated or verified fails the install and leaves the prior install in place. An install that was enforced never silently becomes read-only when its hook file is missing, and a declared read-only profile merges no hook into the hook file.
- Readiness diagnosis checks the live hook file for this adapter, and marks the "no hook file" state as a deliberate read-only install, so multi-host sync verifies a read-only desktop target without calling it a failure.
- Multi-host sync discovers a desktop target through `DELIVERY_DESKTOP_SKILLS_DIR` (existing rule) or through a shared CLI skills directory, reinstalls it with the adapter its manifest records, and verifies it. Verification reports `hooks=verified` for a full-lifecycle target and `hooks=read-only` for a read-only target. A target whose hook file lost its denial hook still fails.
- Keep every Claude Desktop product reference inside `adapters/claude-desktop/`, its documentation, and the adapter-specific branch of readiness diagnosis. Generic skills, `factory/RUNTIME.md`, and `factory/CONVENTIONS.md` stay untouched.

## Capabilities

### New Capabilities

- `claude-desktop-adapter`: how the Claude Desktop adapter installs in each profile, upgrades to full-lifecycle, reports readiness, takes part in multi-host sync, and stays out of generic text.

### Modified Capabilities

- None.

## Impact

- Adds `adapters/claude-desktop/adapter.json` (new), `adapters/claude-desktop/install.sh` (new), `adapters/claude-desktop/setup.sh` (new), `adapters/claude-desktop/rollback.sh` (new), `adapters/claude-desktop/settings.json` (new), `adapters/claude-desktop/skill-overlay.md` (new), and `adapters/claude-desktop/README.md` (new).
- Updates `install.sh` (exports the replaced install's runtime manifest path to the adapter setup step, and runs an adapter's optional `rollback.sh` when an install fails), `adapters/sync-hosts.sh` (verification of a read-only desktop target and its output label, and keeping the adapter an installed directory records), `factory/scripts/doctor.ts` (live hook check for this adapter), `adapters/README.md`, `docs/reference.md`, `docs/getting-started.md`, and `docs/extending.md` (the optional `rollback.sh` contract).
- Adds `factory/scripts/claude-desktop-adapter.test.ts` (new) and extends `factory/scripts/claude-settings.test.ts`.
- Adds one function, `removeClaudeAgentSummaryPreload`, to `factory/scripts/claude-settings.ts`. Reuses the rest of that file, `factory/scripts/claude-agents.ts`, `factory/scripts/commit-guard.ts`, and the existing host profile classifier. No new dependencies.
- Out of scope: changing the Claude Code CLI adapter, building a custom desktop MCP server, and a native desktop GUI application.
