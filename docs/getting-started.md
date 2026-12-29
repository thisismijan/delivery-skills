# Getting started

Runtime: Bun `>=1.4.2 <2.0.0` on operator machines (CI stays pinned to `1.4.2`
from `factory/package.json` `packageManager`). The installer accepts any
same-major compatible Bun version and fails closed with the exact install
command when Bun is missing, older than `1.4.2`, or `>=2.0.0`. Put
`${DELIVERY_BIN_DIR:-$HOME/.local/bin}` on `PATH` so installed provider tools
are visible to doctor.

Cursor can enforce mutating stages after its adapter writes and verifies
`~/.cursor/hooks.json`. Reload Cursor after install so that hook loads. Until
doctor shows Mutation guard as ready, only read-only stages run.

## 1. Clone and install

```bash
git clone https://gitlab.com/Sheikh.Ahmed1/delivery.git
cd delivery
./install.sh --help
```

`--skills-dir` is required. Named host wrappers live under
[`adapters/`](../adapters/README.md). Forge and tracker packages live under
[`providers/`](../providers/README.md). `--provider` may be repeated.

Generic install (no host overlay, no remote provider):

```bash
./install.sh --skills-dir .agents/skills
```

Typical GitHub personal-skills install on Cursor (host wrappers install the
generic `local-files` pack by default and forward `--provider` flags):

```bash
bash adapters/cursor/install.sh --provider github
```

GitHub pull requests with Jira tickets:

```bash
bash adapters/cursor/install.sh --provider github --provider jira
```

Claude Code and Codex follow the same pattern with
`adapters/claude-code/install.sh` and `adapters/codex/install.sh`. Each host
wrapper installs and verifies a denial hook. Reload the host (and review/trust
the hooks via `/hooks` in Codex) before mutating stages.

Claude Desktop has its own wrapper, `adapters/claude-desktop/install.sh`. It
needs no Claude command line, daemon restart, or preload. Without a local Code
hook file it installs the read-only profile, which runs every read-only stage.
With a local Code hook file it verifies the denial hook and installs the full
lifecycle. See [adapters/claude-desktop/README.md](../adapters/claude-desktop/README.md).

On Cursor you can install the same pack as a local plugin instead, which also
declares the judging agents read-only:

```bash
bash adapters/cursor/install-plugin.sh
```

Two safeguards are opt-in per target repository. Neither changes anything until
its file exists:

- `.delivery/zones`: one `red <path or glob>` or `yellow <path or glob>` per
  line, drawn by the people who own the code. Red zones get every review lens
  and need a person's approval before a change is built there. Yellow zones
  get a characterization pass before a change touches them.
- `.delivery/sandbox.json`: a container engine and image `/delivery init` saves
  only on your approval, so parallel workers each run in their own container.
- `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`:
  portable, version-controlled target-repo skills scaffolded only on explicit
  confirmation (`--scaffold-project-skills --confirm-project-skills`) and
  calibrated to your repository's invariants, subsystem scorecards, and
  pre-commitment research loop.

## 2. Reload and diagnose

Reload the host session so it loads the installed skills. Enter the git
repository you want to deliver, then:

```bash
export FACTORY_ROOT="/path/to/skills/_factory"
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

Doctor groups **Ready now**, **Needs setup**, **Host limitation**, and
**Human-owned**. It reports credential presence, never values. It distinguishes
**read-only lifecycle** from **full lifecycle**. An unpinned Bun version is a
setup item, not a read-only blocker. Mutating stages still need a verified
denial hook. Optional forge, tracker, or OpenSpec tools can remain unset.
If the host has GitHub, GitLab, or Atlassian session tools, doctor records
them and treats authenticated mappings as a live transport.

A desktop application started outside an interactive shell often has a short
`PATH`. When Bun, a provider tool, or OpenSpec is not on `PATH`, doctor looks in
the common user binary directories (`DELIVERY_BIN_DIR`, the Bun install
directory, `~/.local/bin`, `~/bin`, `/opt/homebrew/bin`, and `/usr/local/bin`).
It reports the exact path it found and tells you which directory to add to the
`PATH` of the desktop session environment. Then quit and reopen the desktop
application so it reloads that environment; restarting a shell does not change
it. A missing or unpinned Bun on such a host prints the install command with the
same reload guidance. If the shell cannot find `bun` to start doctor, run it with
the absolute path, for example `"$HOME/.bun/bin/bun" "$FACTORY_ROOT/scripts/doctor.ts"`.
Doctor never installs a binary or edits a shell profile.

## 3. Confirm work items

For one-step initialization (writes `.gitignore` and `.delivery/work-items.json`
and skips optional board-map, worktree-file, and sandbox prompts):

```bash
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --quick --work-items local-files
```

Running `delivery-init.ts --quick` without `--work-items` lists available
options (with a non-authoritative remote hint if `origin` points to GitHub or
GitLab) and exits non-zero until you confirm one explicitly.

For full interactive setup:

```bash
bun "$FACTORY_ROOT/scripts/work-item-config.ts" options \
  "$FACTORY_ROOT/runtime-manifest.json"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items local-files
```

Use a remote id (`github`, `gitlab`, `jira`) only when doctor shows that
tracker as ready. Init without `--work-items` prints the list and exits
non-zero until you confirm. The choice is stored in
`.delivery/work-items.json`.

For Jira through Atlassian session tools, record both repository settings:

```bash
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items jira \
  --setting project=DEL --setting site=https://example.atlassian.net
```

New work items are assigned to the user the provider's credentials belong to.
To plan them into a sprint or milestone too, record where they should go. For
Jira, record the board, and new issues go into its active sprint:

```bash
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items jira --setting board=42
```

Each provider's README lists its placement settings: `assignee`, plus `sprint`
for Jira and `milestone` for GitHub and GitLab.

Init also adds `.delivery/` and `.review/` to `.gitignore` once. After
configuration it reprints only unresolved doctor checks, not the full ready
and human-owned lists.

To opt in to the three target-repo project skills during init and verify
calibration afterwards:

```bash
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items local-files \
  --scaffold-project-skills --confirm-project-skills
bun "$FACTORY_ROOT/scripts/project-skills.ts" check .
```

`project-skills.ts check` exits `3` while template `[...]` placeholders remain
and exits `0` once all three skills are calibrated.

## 4. Run delivery

```text
/delivery help
/delivery doctor
/delivery status
/delivery research <idea>
/delivery monitor [--port <port>]
/delivery <idea or PRD path>
/delivery auto max <idea, PRD path, or key>
```

`/delivery monitor` starts the read-only localhost session monitor bound
strictly to `127.0.0.1` (default port `4319`; optional unprivileged `--port`
from `1024` to `65535`). It works immediately after install without requiring
`/delivery init`, `.delivery/work-items.json`, or an enforced mutation guard,
and aggregates live sessions across `delivery`, `cursor-cloud`, `claude-code`,
`claude-desktop`, `codex-cli`, `cursor-cli`, and `cursor-ide`. See
[workflow](workflow.md#agent-session-monitor) and
[reference](reference.md#agent-session-monitor).

The optional `min` or `max` after the verb sets the run's level: fewer
workers and retries for cheaper runs, or more workers, every review lens, and
a frontier implementer for faster, deeper runs. Leave it out for `standard`.
See [Levels](../README.md#levels).

Read-only stages run with a smaller capability set. Mutating stages need
`mutation.guard` with `enforcement: "enforced"` after the host adapter
verifies its denial hook.

See [workflow](workflow.md) and [examples](examples.md) next. Diagnostic
shadow profiling defaults off. Review lenses scale with demonstrated risk.
The knobs are the run's level, `ROUTING_PROFILING`, and
`MAX_PARALLEL_WORKTREES`; details are in [reference](reference.md).

## 5. Optional local MCP server (`delivery mcp`)

Any MCP-capable host can call the seven core deterministic delivery tools
(`delivery_doctor`, `delivery_step`, `delivery_test_gate`, `delivery_diff_scan`,
`delivery_forge_op`, `delivery_work_item_op`, `delivery_sessions`) over local
stdio with zero network sockets while enforcing the exact same `mutation.guard`,
`.review/` note-jail, `approved: true`, and human-owned action boundaries.
Shell CLI mode remains 100% functional when MCP is not registered, and
`install.sh` never modifies your host MCP config automatically.

Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`), Claude Code (`.mcp.json`),
and generic JSON MCP hosts:

```json
{
  "mcpServers": {
    "delivery": {
      "command": "delivery",
      "args": ["mcp"]
    }
  }
}
```

Claude Code CLI registration:

```bash
claude mcp add delivery -- delivery mcp
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.delivery]
command = "delivery"
args = ["mcp"]
```

