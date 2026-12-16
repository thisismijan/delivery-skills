# Claude Desktop adapter

Claude Desktop runs the delivery pack in two ways, and this adapter serves both
from one install command:

| Session | Local Code hook file | Profile | Stages |
|---------|----------------------|---------|--------|
| Chat or Cowork (MCP tools only) | none | `read-only` | discover, triage, groom, review, ship, verify, retro, improve, status, help |
| Code (local sessions) | present, with a verified denial hook | `full-lifecycle` | every stage |

Unlike the [Claude Code adapter](../claude-code/README.md), this adapter does
not need the Claude command line. It never restarts a daemon, never adds a Bun
preload to your settings, and never creates a settings file for you.

## Install

From the clone:

```bash
bash adapters/claude-desktop/install.sh
```

The wrapper installs the generic pack, this adapter, and GitLab as a default
provider into `${DELIVERY_DESKTOP_SKILLS_DIR:-$HOME/.claude/skills}`. Extra
arguments are forwarded, so `--provider github` or
`--provider github --provider jira` replace or compose that default.

Setup then looks for the local Code hook file at
`${CLAUDE_DESKTOP_HOOKS_FILE:-$HOME/.claude/settings.json}`:

- **No hook file (Chat or Cowork).** Setup finishes successfully on the
  `read-only` profile. No Claude settings file is written (the default GitLab
  provider still installs its tools in `~/.local/bin`), and a mutating stage is
  refused with a handoff brief that names the command to paste on a host that
  can build.
- **Hook file present (Code).** Setup first checks that the installed guard
  script denies a refused command (a force push), then merges the Bash and MCP
  `PreToolUse` denial hook into the file without removing your other settings,
  backs the file up to `<file>.delivery-backup` (a rerun replaces that backup,
  and the backup holds the file after setup removed a stale preload or filled
  an empty file), re-reads it to verify the hook, and records the enforcement
  evidence. The install then reports the `full-lifecycle` profile. A symbolic
  link is followed, so a managed settings file stays a link. It also installs
  the factory agents as native subagents in
  `${CLAUDE_DESKTOP_AGENTS_DIR:-$HOME/.claude/agents}`, keeping the judging
  agents read-only. Start a new Code session afterwards so it loads the hook.

A hook file that is not valid JSON, cannot be written, or whose installed guard
does not deny fails the install and keeps the previous install in place. The
file is left unchanged. If any later install step fails, the installer puts the
hook file (with its mode) and the native agents folder back as they were before
setup. If that restore fails, the installer keeps the saved copies and prints
their folder.

Setup also removes a stale agent-summary preload that the Claude Code adapter
wrote for the same install directory, including on a declared read-only
install. This adapter does not install the preload script, so a leftover flag
would stop every `bun` hook command.

## Check readiness

From the **target repository**:

```bash
export FACTORY_ROOT="${DELIVERY_DESKTOP_SKILLS_DIR:-$HOME/.claude/skills}/_factory"
export CLAUDE_DESKTOP_HOOKS_FILE="${CLAUDE_DESKTOP_HOOKS_FILE:-$HOME/.claude/settings.json}"
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

- On a read-only install, doctor reports `Host profile` as ready with the
  runnable stages. The `Mutation guard` row is a host limitation, not a failure.
- On a full-lifecycle install, doctor reports `Mutation guard` ready only while
  the hook file still carries the denial hook, and the verdict says the full
  lifecycle is ready.

## Upgrade, downgrade, and drift

- **Upgrade.** Create the Code settings file (or open a Code session once so it
  exists), then rerun the wrapper. The install becomes `full-lifecycle` after
  the hook verifies.
- **Never a silent downgrade.** When the previous install was enforced and the
  hook file has gone missing, the rerun fails and names the file. Restore the
  file, or set `CLAUDE_DESKTOP_HOOKS_FILE` to where it lives. To go back to
  read-only on purpose, remove the installed `_factory` directory and install
  again.
- **Keep read-only on purpose.** Add `"profile": "read-only"` to the installed
  `_factory/runtime-manifest.json`. Reinstalls keep that declaration and merge
  no hook into the hook file (a stale preload is still removed). A declaration can only lower a host, never raise it.
- **Drift.** If the hook file loses the denial hook later, doctor reports the
  mutation guard as needing setup and the profile as read-only until you rerun
  the wrapper. Stage gating reads the installed manifest, so it keeps allowing
  mutating stages until then. Fix the drift before you start one.

## Multi-host sync

Set `DELIVERY_DESKTOP_SKILLS_DIR` to the install directory (or leave the
default, which the Claude skills rule also finds) and run:

```bash
bash adapters/sync-hosts.sh
```

Sync reinstalls the directory with the adapter its manifest records, then
verifies the adapter, the constitution hash, and the hook. A read-only install
verifies as `hooks=read-only`, a full-lifecycle install as `hooks=verified`, and
a target whose hook file no longer verifies fails the sync. Use one adapter per
skills directory: do not install the Claude Code adapter into the same
directory.

## Environment

| Variable | Role |
|----------|------|
| `DELIVERY_DESKTOP_SKILLS_DIR` | Install directory (`~/.claude/skills`), also how sync finds it |
| `CLAUDE_DESKTOP_HOOKS_FILE` | Local Code hook file (`~/.claude/settings.json`) |
| `CLAUDE_DESKTOP_AGENTS_DIR` | Where the factory agents are installed as native subagents (`~/.claude/agents`) |
