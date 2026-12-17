# Codex adapter

Codex loads personal skills from `~/.agents/skills/<name>/SKILL.md` (with
legacy support for `~/.codex/skills`).

From the clone:

```bash
bash adapters/codex/install.sh
# equivalent compatibility route:
bash adapters/compat.sh --codex
```

The wrapper installs the generic pack, this adapter, and GitLab as a default
provider. Extra arguments are forwarded, so `--provider github` or
`--provider github --provider jira` replace or compose that default:

```bash
bash adapters/codex/install.sh --provider github
bash adapters/codex/install.sh --provider github --provider jira
```

It additively installs and verifies the `Bash` and `mcp__.*` `PreToolUse`
mutation hooks in `${CODEX_HOOKS_FILE:-${CODEX_HOME:-$HOME/.codex}/hooks.json}`,
preserving unrelated settings and writing a `.delivery-backup` before
replacement. It also installs every factory agent as a standalone custom agent
TOML file in `${CODEX_AGENTS_DIR:-${CODEX_HOME:-$HOME/.codex}/agents}`,
omitting `model` so Codex inherits the resolved model from the parent session
or spawn call. A reinstall replaces only the agents it installed, recorded in
`.delivery-agents.json` there, and refuses to replace an agent of the same name
it did not install.

Reload Codex after install and open `/hooks` to review and trust the installed
hooks (Codex skips untrusted non-managed hooks by hash). Enter the target
repository, and run:

```bash
export FACTORY_ROOT="${CODEX_SKILLS_DIR:-$HOME/.agents/skills}/_factory"
bun "$FACTORY_ROOT/scripts/doctor.ts"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items local-files
```

Codex-only behaviour:

- Correctness pass is `/code-review-max` from this pack.
- Parallel work uses Codex subagents defined under `~/.codex/agents/*.toml`.
  Codex subagents inherit the parent session's sandbox and approval policy (a
  custom agent file cannot create a separate read-only sandbox), so read-only
  guidance for judging agents stays advisory in `developer_instructions`. The
  mutation guard hook still blocks merge, close, force-push, hard reset, and
  tracker writes for every agent.
- Selected provider tools land in `~/.local/bin`. Put that directory on
  `PATH`. Doctor probes the **selected** provider, not GitLab by default, and
  never prints secret values.
- Codex is declared **enforced only after setup verifies** user-level
  `${CODEX_HOOKS_FILE:-${CODEX_HOME:-$HOME/.codex}/hooks.json}`. The
  `PreToolUse` hook (`Bash` and `mcp__.*`) runs
  `commit-guard.ts --protocol codex`: it blocks merge/close, force-push, hard
  reset, tracker mutation, and equivalent API calls, and denies a malformed or
  command-less payload. Reload Codex and trust the hook in `/hooks` after
  install. A failed hook setup restores the prior skill install and leaves
  mutating stages blocked. Until doctor shows Mutation guard as ready, do not
  merge, close, force-push, hard-reset, or mutate GitHub, GitLab, or Jira state
  as a workaround.

## Optional local MCP server (`delivery mcp`)

To expose the seven core deterministic delivery tools over local stdio (zero
network ports) in Codex, add `delivery` to `${CODEX_HOME:-~/.codex}/config.toml`:

```toml
[mcp_servers.delivery]
command = "delivery"
args = ["mcp"]
```

Ensure `${DELIVERY_BIN_DIR:-$HOME/.local/bin}` is on `PATH` (or pass the full
path to the installed `delivery` shim). The installer never edits your Codex
MCP configuration automatically, and direct shell CLI mode stays 100%
functional without MCP registration.
