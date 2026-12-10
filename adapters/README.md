# Host adapters

An adapter is a runtime integration. The generic installer never infers a host.
Pass `--adapter <name>` after `--skills-dir`, or run the named wrapper in that
adapter directory.

| Adapter | Wrapper | Mutation boundary |
|---------|---------|-------------------|
| [`cursor`](cursor/README.md) | `adapters/cursor/install.sh`, or `adapters/cursor/install-plugin.sh` for a local plugin that declares the judging agents read-only | Enforced after setup verifies `hooks.json`. |
| [`claude-code`](claude-code/README.md) | `adapters/claude-code/install.sh` | Enforced after setup verifies the PreToolUse hook. |
| [`codex`](codex/README.md) | `adapters/codex/install.sh` | Enforced after setup verifies `hooks.json` (`PreToolUse`) and you trust it in `/hooks`. |

The Cursor, Claude, and Codex wrappers currently also pass `--provider gitlab` as a
convenience. That is not the only supported stack. Extra arguments are
forwarded to `install.sh`, so you can add another provider or replace GitLab:

```bash
bash adapters/cursor/install.sh --provider github
bash adapters/cursor/install.sh --provider github --provider jira
```

Later `--provider` values overlay per capability. GitHub can keep pull-request
inspection and review publication while Jira replaces work-item operations.

After install, reload the host, then from the **target repository**:

```bash
bun "$FACTORY_ROOT/scripts/doctor.ts"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items <provider-id>
```

Init without `--work-items` lists options and exits until you confirm one.
Installing a provider is not consent to use it as the work-item source.

## Multi-host sync and constitution skew

When you use more than one host (for example Cursor and Claude Code), sync them
together from the same checkout so every host receives the same `_factory`
runtime and SDLC constitution hash:

```bash
bash adapters/sync-hosts.sh
bash adapters/sync-hosts.sh --provider gitlab
bash adapters/sync-hosts.sh --target cursor:/path/to/cursor/skills --target claude-code:/path/to/claude/skills
bash adapters/sync-hosts.sh --dry-run
```

Without `--target`, `sync-hosts.sh` discovers hosts from `CURSOR_SKILLS_DIR` /
`CLAUDE_SKILLS_DIR` / `CODEX_SKILLS_DIR` or existing delivery installs with
`~/.cursor/skills/_factory/runtime-manifest.json`,
`~/.claude/skills/_factory/runtime-manifest.json`, and
`~/.agents/skills/_factory/runtime-manifest.json` (when `adapter` is `codex`,
falling back to `${CODEX_HOME:-~/.codex}/skills`). It will not silently install
into a bare `~/.cursor`, `~/.claude`, `~/.agents`, or `~/.codex` directory
without a prior install. When
`--provider` is omitted, each existing target preserves the providers recorded
in its current `runtime-manifest.json`. After running `install.sh` for each
target, `sync-hosts.sh` verifies each target's `adapter` entry in
`runtime-manifest.json`, its constitution hash and `SDLC-CONSTITUTION.md`
digest against the checkout, and its mutation-guard hooks, exiting non-zero if
any install or hook verification fails.

`doctor.ts` also checks active `.delivery/runs/*.run-contract.json` files
(respecting `DELIVERY_STATE_ROOT`) against the installed constitution hash. If
a host drifted behind or ahead of an active run contract, doctor reports the
skew with the run id, expected and installed hashes, and the exact reinstall
command. Re-sync hosts from the matching commit with `bash adapters/sync-hosts.sh`
(or `./install.sh --skills-dir <dir> --adapter <name>`), or supersede the run
contract if the constitution change was intentional.
