# Troubleshooting

Run doctor from the target repository:

```bash
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

## Bun missing or wrong version

The installer stops if Bun is missing and prints:

```bash
curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"
```

Restart the shell, confirm `bun --version`, and rerun install. An older Bun
earlier on `PATH` (often Homebrew) keeps doctor listing a setup item; put
`~/.bun/bin` first or uninstall that package. Read-only stages can still run
on a present but unpinned Bun. `DELIVERY_INSTALL_SKIP_BUN` is for tests only.

## Session tools present but doctor still wants CLI adapters

Run `/delivery doctor` from the host that exposes those tools so it can write
`.delivery/runtime/mcp-inventory.json`. Doctor cannot see session tools from a
plain terminal unless that file already exists. Authenticate a server that only
exposes `mcp_auth`, then rerun doctor. Remaining operations that the session
does not map still need the CLI adapter.

## Tools installed but doctor says missing

Provider binaries land in `${DELIVERY_BIN_DIR:-$HOME/.local/bin}`. Add that
directory to `PATH` in the same shell the host uses for subprocesses.

## Desktop app cannot find Bun, provider tools, or OpenSpec

Desktop hosts launched from an application launcher often inherit a minimal
`PATH` that omits user directories. When Bun, a provider tool, or OpenSpec is
missing from `PATH`, `doctor.ts` checks common user binary locations
(`DELIVERY_BIN_DIR`, the Bun install directory, `~/.local/bin`, `~/bin`,
`/opt/homebrew/bin`, and `/usr/local/bin`), reports the exact binary path it
found, and prints the directory to add to the desktop session environment.
Quit and reopen the desktop application after updating its environment;
restarting a terminal tab does not reload the app's environment. If `bun`
itself is not on `PATH`, run doctor with the absolute path, such as
`"$HOME/.bun/bin/bun" "$FACTORY_ROOT/scripts/doctor.ts"`.

## Fresh Cursor Cloud Agent VM says Mutation guard needs setup

When skills are installed into a shared Cursor Cloud Agent store
(`/cursor/stores/user/skills`), a fresh VM mounts those skills without a
VM-local `~/.cursor/hooks.json`. Doctor detects the mounted store install and
reports Mutation guard as needing setup. Bootstrap and verify the VM-local
hook once per fresh VM:

```bash
bun "$FACTORY_ROOT/scripts/cursor-store-hook.ts" bootstrap "$FACTORY_ROOT"
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

Read-only stages still run before bootstrap; mutating stages remain blocked
until `hooks.json` is verified.

## Mutating stage refused on a read-only host profile

A runtime installed with the `read-only` profile (such as generic install or
Claude Desktop without a local Code hook file) can run discovery, triage,
grooming, status, doctor, and read-only review briefings, but refuses mutating
stages (`draft`, `execute`, `address-comments`, `auto` mutations, `archive`)
and prints a structured handoff brief. Continue the mutating stage in a
`full-lifecycle` host whose denial hook is verified, or install a
full-lifecycle adapter and verify its hook with doctor.

## Claude Desktop install refuses silent downgrade

When a previously verified `full-lifecycle` Claude Desktop install is rerun
after its local Code hook file was moved or removed, the installer stops
rather than silently downgrading the runtime to `read-only`. Restore the local
Code hook file (`CLAUDE_DESKTOP_HOOKS_FILE` or `~/.claude/settings.json`) and
rerun to stay on `full-lifecycle`. To switch back to `read-only` on purpose,
remove the installed `_factory` directory first and rerun the adapter.

## Doctor reports single-model host inventory

When a host advertises only one model identifier, `model-catalogue.ts` resolves
both `standard` and `frontier` capabilities safely to that single advertised
model so delivery does not fail or invent fake model aliases. Doctor notes
single-model inventory so you know tier separation is not active on that host.

## Parallel worker dispatch stops with remote-worker fail-closed

When `worker.dispatch` is configured in `remote-worker` mode without a
verified remote reconciliation adapter, `worker-dispatch.ts` refuses dispatch
rather than dropping journal reconciliation or mutating the shared workspace
unsafely. Use `local-worktree` mode on a host that supports same-VM worktrees,
or run single-ticket work until a verified remote reconciliation adapter is
available.

## Starting delivery outside a git repository or in a multi-repo workspace

If you invoke `/delivery` from a parent folder that holds multiple git
repositories, `workspace-repos.ts` discovers the candidate repositories and
asks you to choose one before reading or writing `.delivery/` state. If no git
repository is found, enter the target repository (or pass its path) and rerun.

## Cursor mutating stages blocked

Reload Cursor after install so `~/.cursor/hooks.json` loads. Doctor should
show Mutation guard as ready. If it still asks you to rerun the Cursor
adapter, set `CURSOR_HOOKS_FILE` if you keep hooks outside the default path,
then reinstall. Read-only stages still run while the hook is missing.
Do not merge, close, force-push, or hard-reset from the agent, and do not
move tickets other than through `board-status.ts sync`.

## Codex mutating stages blocked

Reload Codex after install so `${CODEX_HOME:-~/.codex}/hooks.json` loads, and
open `/hooks` in Codex to review and trust the installed `PreToolUse` hooks
(Codex skips untrusted non-managed hooks by hash). Doctor should show Mutation
guard as ready. If it still asks you to rerun the Codex adapter, set
`CODEX_HOOKS_FILE` (or `CODEX_HOME`) if you keep hooks outside the default
path, then reinstall. Read-only stages still run while the hook is missing.

## GitHub install still looked like GitLab

Older doctor always probed GitLab tools. Current doctor follows the runtime
manifest. Reinstall, then confirm the report names `github-forge` rather than
`gitlab-forge`. Wrappers still default to GitLab unless you pass
`--provider github`.

## Init exits 1

`delivery-init.ts` without `--work-items` lists providers and exits until you
confirm one. Pass `--work-items local-files` (or `github` / `gitlab` / `jira`).
Init exits 0 when the work-item provider is confirmed and read-only lifecycle
is ready; remaining optional setup is printed without failing the command.

## Saved remote provider unavailable

Delivery does not fall back to local files. Reinstall the provider, restore
credentials, or `delivery-init.ts --work-items <id> --replace` after an
explicit choice. Selection does not migrate existing items.

## Legacy `~/token` file detected

GitHub and GitLab no longer share `~/token`. Move the credential to a
dedicated `~/github-token` or `~/gitlab-token` file (or use `GITHUB_TOKEN` /
`GITLAB_TOKEN`, `GH_TOKEN_FILE` / `GL_TOKEN_FILE`, or `gh`/`glab auth login`)
and delete `~/token` to clear the `Legacy token file` doctor notice.

## Truncated GitHub diffs

The GitHub adapter refuses incomplete file or diff views instead of reviewing
a partial patch. Increase GitHub's ability to return the full patch, or split
the change.

## Pipeline is still waiting

Waiting is expected while the exact revision is queued, running, or not visible
yet. Delivery subscribes to a host event when one is available and ends the
turn; it does not poll in the background. If no event wakes the run, use the
resume command it printed:

```text
/delivery auto <KEY>
```

Each resume reads forge evidence again. An event payload is only a wake-up
signal and never substitutes for exact-revision status.

## Merge request was green but the default branch failed

These are separate checkpoints. Resume `/delivery auto <KEY>` so delivery can
inspect the exact merged revision. If the failure is attributable, within the
frozen run contract, and under the attempt budget, recovery uses a new reviewed
change. Delivery does not push to the default branch or revert the merge.

If the failure is transient, unrelated, ambiguous, outside approved scope, or
over budget, the run stops with the revision, failed checks, sanitized
evidence, and suggested owner. A provider retry remains a human action; retry it
in the forge and then resume delivery.

## Pipeline status belongs to another revision

Do not treat it as success. Confirm that the forge provider can read the exact
change head or merged revision and that credentials permit pipeline evidence.
GitHub tokens may need access to statuses or check runs. Missing or stale
evidence fails closed rather than falling back to the branch's latest pipeline.

## Run stops with "frozen under an older SDLC constitution"

The pack was upgraded under a run, and the new constitution changed the list
of actions people own. The run's frozen contract no longer matches. Nothing is
lost: the message names the changed action and the contract's hash. Approve
the plan again as the next plan version, with `supersedesHash` set to that
hash, a reason, and the affected invariant. Freeze it, then run
`sdlc-constitution.ts supersede <old-contract.json> <new-contract.json>`. When
that passes, the new contract replaces the old one and the run carries on.

## Run stops with "this run was approved at the min level"

The level is part of the approved plan. Resuming with a different level word
stops instead of quietly changing how much the run spends. Resume without a
level word to keep the approved level. To change it, ask delivery for a new
plan version at the new level, give the reason, and approve it.

## "Unknown delivery level" or "Name one delivery level, not two"

The level words are `min`, `standard`, and `max`, in lowercase, either first
or right after the verb. `DELIVERY_LEVEL` in the environment must be one of
the same three; anything else fails closed before any stage runs.

## Config refuses `BUDGET_MODE=enforce`

`enforce` needs a positive `BUDGET_LIMIT`. Set both, or use `report` (the
default) to print labelled spend without pausing. Unknown `BUDGET_MODE` or
`BUDGET_UNIT` values fail closed the same way.

## Run stops at `[paused: budget]`

Spend reached a soft, hard, or pre-fan-out ceiling. Read the spend brief, then
choose: carry on (soft or unmeasured only), raise the limit, or stop. Apply the choice with
`run-spend.ts raise-ceiling` or `confirm` before you resume. A budget pause is
not a terminal stop and never kills the run.

## OpenSpec archive fails

Install the OpenSpec CLI on PATH, or `--provider openspec` and rerun setup.
Archive only after a human merge. The bundled archive skill must not fold
specs during execute.

## Combining two forge providers

Last overlay wins. A second forge provider replaces the first for
`forge.change` and `review.publish`. Mix forge + Jira instead of two forges.

## Secret printed in a log

Doctor, installer, and adapters must never print token values. If you see
one, treat it as a bug: rotate the credential and open a report. Do not paste
doctor output that you think contains a secret into a ticket.

## Execute stops for a red zone

`risk-zones.ts check` or `check-diff` exited 3: the change's plan or its diff
reaches a red zone in `.delivery/zones`. A person approves by adding an
Approvals line to the run ledger in their own words that names
`red-zone <changeName>`, then resumes. Plan approval and
`continuous-delivery: yes` do not count. Exit 1 means the map has a line that
is not `red <path>` or `yellow <path>`; doctor names it.

## Branch update stopped

`branch-update.ts` exit 4 means someone pushed to the change branch after
delivery read it, so nothing was pushed. Look at what they added, then resume
with `/delivery auto <KEY>`. Exit 1 usually means the worktree had uncommitted
files or was not at the expected head. A conflict-resolver handoff that lists
anything under **Could not keep** also stops: resolve that hunk by hand.

## Sandbox containers left behind

Doctor lists containers from runs whose coordinator stopped. Remove one run's
containers with
`bun "$FACTORY_ROOT/scripts/sandbox-run.ts" reap <repoRoot> <run-id>`. It
touches only containers labelled with that run and exits 1 if the engine
refuses one.

## Improvement evaluation asks for more runs

`paired-evaluation.ts` exit 3 is a close call at three runs per arm. Add runs 4
and 5 to the same plan (baseline first, then candidate first), regenerate the
evidence, and evaluate again. Five runs always decide. Evidence with one run
per arm is refused.

## Skill size check fails

A `SKILL.md`, delivery workflow, subagent prompt, cold-start load budget, or
`frontmatter:descriptions` grew past its ceiling in
`factory/skill-size-ceilings.json`. Slim it, or raise the ceiling with
`bun scripts/skill-size.ts raise <target>` in the same change.

## Doctor says the Cursor plugin drifted

The plugin's agents or stage-skill markings no longer match the factory it
carries, usually after pulling a new pack version without reinstalling the
plugin. A judge listed as "not read-only" can edit files. Reinstall with
`bash adapters/cursor/install-plugin.sh` and reload Cursor.

## A provider answered HTTP 404

GitHub and GitLab answer 404, not 403, when a token cannot read a private
repository or project. Jira answers 404 when an account lacks browse
permission. So "answered HTTP 404 for GET /projects/..." usually means the
token lacks access, not that the change or issue is missing. The message names
the request and where the token came from, such as `GITLAB_TOKEN`. When a
machine holds several tokens, check that this one is a member of the project
the repository's origin points to. For GitLab, set `GL_PROJECT` and `GL_HOST`
if the origin names a different project.

## Replies the factory posted are answered again

The comment filter treats a thread as handled once it holds an audit reply,
one starting with `**delivery** ·`, from a factory author. The factory posts
as the account that opened the change, so `/address-comments` and release
readiness pass that change to the filter with `--change`, and its author
counts. Replies posted from any other account count only when that account is
named in `DELIVERY_FACTORY_AUTHORS`.

## A stage keeps hitting the same failure

A stage applies its documented recovery once. If the failure remains, it files
a papercut before any second retry of that action:

```bash
bun "$FACTORY_ROOT/scripts/papercut.ts" file <repo-root> <run-id> --stage <stage> --script <script-or-skill> --tried <text> --expected <text> --actual <text> --fix <text> --severity <friction|bug|docs>
```

Reports are one JSON file each under
`<state-root>/runs/<run-id>/papercuts/` (`.delivery/` unless
`DELIVERY_STATE_ROOT` is set), never beside the installed skill, and are never
overwritten. Read them with `papercut.ts list <repo-root> <run-id>`, or
`papercut.ts group <repo-root> <run-id>` to count them by script or skill.
Filing never opens a work item, merge request, or forge note. Only an
operator-approved improve round or an ordinary ticket changes the skill or the
tracker.

## Failed pipeline diagnosis stays incomplete

On a failed exact-revision pipeline, auto uses a standard-tier diagnosis
worker and checks the return with:

```bash
bun "$FACTORY_ROOT/scripts/worker-result-bounds.ts" check \
  --root "<state-root>" --root "<worker-journal-dir>" <diagnosis-result.json>
```

A non-zero exit means the envelope is malformed, oversized, or points outside
the roots. Treat diagnosis as incomplete; do not retry the worker from that
return. `pipeline-route.ts` remains the authority for retry or escalate.

## Conductor bootstrap exits non-zero

Phase 1 runs `conductor-bootstrap.ts` once after the ledger reconcile. A
non-zero exit is a terminal stop: fix next-action, spend, or the frozen
contract, then resume. Do not invent next-action or contract identity by hand.

## Skill-quality check fails in CI

`skill-quality.ts check` fails when an allowlisted workflow lacks numbered
soft-verified steps or an error-recovery table whose fixes are only
"try again". Fix the workflow wording; do not remove the workflow from the
allowlist unless that change is deliberate.

## Workers stopped as `[stopped: worker idle]` with preserved worktrees

When parallel build workers time out before opening a change, `auto` marks
their keys `[stopped: worker idle]` and `worktree-close.ts` preserves any
worktree with uncommitted or unpushed work. Re-running `/delivery auto` (or
`$delivery auto` in Codex) skips stopped keys by design. To resume those keys
without losing preserved work or bypassing gates:

```bash
# 1. Verify no active worker, no open PR/MR, valid spec, and exact checkpoint
delivery recover-idle check <repoRoot> <runId> <KEY> <find-result.json>

# 2. Apply operator-approved transition ([stopped: worker idle] -> [executing])
delivery recover-idle apply <repoRoot> <runId> <expected-generation> <KEY> <find-result.json> \
  --who <name> --words "resume <KEY> from preserved worktree after idle stop"
```

Then resume the run in your host (`/delivery auto <runId>` or `$delivery auto <runId>`
in Codex). Keys with a verified red-gate artifact resume at implementation
(`resumeFrom: "implement"`); keys with saved test changes resume at the red
gate (`resumeFrom: "red-gate"`). Failed-stage stops (`[stopped: gate failed]`,
etc.) remain permanently blocked from automatic retry.

## `project-skills.ts check` exits 3 or 1

- **Exit 3 (`missing` or `uncalibrated`):** One or more files under
  `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`
  are missing or still contain template `[...]` placeholders. Scaffold them
  with `delivery-init.ts --scaffold-project-skills --confirm-project-skills`
  (or `project-skills.ts scaffold . --confirm`) and replace every `[...]`
  placeholder with repository-specific invariants, scorecards, and commands.
- **Exit 1 (`invalid`):** A skill file is a symlink, contains NUL bytes, lacks
  valid YAML frontmatter (`name` + `description`), or is missing a required
  section heading. Fix the file as a regular UTF-8 markdown file and rerun
  `bun "$FACTORY_ROOT/scripts/project-skills.ts" check .`.

## Feature-branch edits to project skills are ignored during review or execute

By design, `draft`, `execute`, `review`, `ship`, and `verify` load
`.agents/skills/{design-principles,project-goals}/SKILL.md` strictly from the
default branch (`project-skills.ts load-default`) so a feature branch cannot
relax the rules judging its own diff. Edits on the feature branch are reported
under `branchModifiedSkills` for reviewer visibility and take effect only after
they merge to the default branch. If `load-default` exits `1`, the default
branch itself contains a symlinked or binary `SKILL.md` that must be fixed on
the default branch.
