# Host adapters

An adapter is a runtime integration. The generic installer never infers a host.
Pass `--adapter <name>` after `--skills-dir`, or run the named wrapper in that
adapter directory.

| Adapter | Wrapper | Mutation boundary |
|---------|---------|-------------------|
| [`cursor`](cursor/README.md) | `adapters/cursor/install.sh`, or `adapters/cursor/install-plugin.sh` for a local plugin that declares the judging agents read-only | Enforced after setup verifies `hooks.json`. |
| [`claude-code`](claude-code/README.md) | `adapters/claude-code/install.sh` | Enforced after setup verifies the PreToolUse hook. |
| [`codex`](codex/README.md) | `adapters/codex/install.sh` | Enforced after setup verifies `hooks.json` (`PreToolUse`) and you trust it in `/hooks`. |
| [`claude-desktop`](claude-desktop/README.md) | `adapters/claude-desktop/install.sh` | Read-only profile when no local Code hook file exists, with no daemon or preload step. Enforced after setup verifies the denial hook in the local Code hook file. |

Host wrappers install the generic pack (`local-files` ready immediately) by
default without forcing a remote forge provider. Extra arguments are forwarded
to `install.sh`, so you can add any provider overlay explicitly:

```bash
bash adapters/cursor/install.sh --provider github
bash adapters/cursor/install.sh --provider gitlab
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

Without `--target`, `sync-hosts.sh` discovers these targets. It syncs a
directory only when it already holds an installed
`_factory/runtime-manifest.json`, so it never installs into an unused path:

| Kind | Directory | Notes |
|------|-----------|-------|
| `store` | `${CURSOR_AGENT_STORE:-/cursor/stores/user/skills}` | Only when writable. Installed through a temporary folder and copied in place, as `adapters/cursor/install-store.sh` does. |
| `plugin` | `${CURSOR_PLUGIN_DIR:-~/.cursor/plugins/local/delivery}/skills` | The agents and plugin manifest are rebuilt, as `adapters/cursor/install-plugin.sh` does. |
| `desktop` | `DELIVERY_DESKTOP_SKILLS_DIR` | The adapter is the one its runtime manifest records. |
| `skills` | `CURSOR_SKILLS_DIR` / `CLAUDE_SKILLS_DIR` / `CODEX_SKILLS_DIR`, or `~/.cursor/skills`, `~/.claude/skills`, and `~/.agents/skills` (when `adapter` is `codex`, falling back to `${CODEX_HOME:-~/.codex}/skills`) | |

A `skills` directory is synced with the adapter its manifest records when this
pack has an adapter of that name, so a directory installed by one adapter is
never converted into another's by the rule that found it. A manifest that
records no adapter, or an unknown one, keeps the adapter the rule assumes. A
read-only desktop install (no local Code hook file) verifies as `hooks=read-only`,
and a full-lifecycle install as `hooks=verified`.

A store and a plugin must not record an adapter other than `cursor`. A `desktop`
directory must record an adapter that this pack knows. A directory that lacks a
manifest, a store that is not writable, a store or plugin that records another
adapter, a desktop directory that records no adapter or an unknown one, and a
duplicate of another discovered directory are skipped with one
`skipped <kind> <dir>: <reason>` line on stderr. A default path that does not
exist, and a default codex directory whose manifest does not record `codex`, are
ignored without a note.
A directory found by more than one rule is synced once, as the first kind in the
table that accepts it. A `desktop` directory with no usable adapter does not
claim the path, so a `skills` rule that names the same path can still sync it. An environment variable no longer bootstraps a fresh install: pass
`--target <adapter>:<dir>` to install into a new directory. `--dry-run` lists
every discovered target (with its kind, except `skills` targets) and the
commands it would run, and changes nothing. When `--provider` is omitted, each existing target preserves the
providers recorded in its current `runtime-manifest.json`. After the install,
`sync-hosts.sh` verifies each target's `adapter` entry in
`runtime-manifest.json`, its constitution hash and `SDLC-CONSTITUTION.md`
digest against the checkout, and its mutation-guard hooks, continuing past a
failed target and exiting non-zero if any install or verification fails.

`doctor.ts` also checks active `.delivery/runs/*.run-contract.json` files
(respecting `DELIVERY_STATE_ROOT`) against the installed constitution hash. If
a host drifted behind or ahead of an active run contract, doctor reports the
skew with the run id, expected and installed hashes, and the exact reinstall
command. Re-sync hosts from the matching commit with `bash adapters/sync-hosts.sh`
(or `./install.sh --skills-dir <dir> --adapter <name>`), or supersede the run
contract if the constitution change was intentional.
