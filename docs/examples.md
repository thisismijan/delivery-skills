# Examples

Replace `/path/to/skills` with the `--skills-dir` you installed into. Run
every doctor and init command from the **target git repository**.

## Local files only

Useful for a private repo with no tracker.

```bash
./install.sh --skills-dir /path/to/skills
export FACTORY_ROOT="/path/to/skills/_factory"
export PATH="${DELIVERY_BIN_DIR:-$HOME/.local/bin}:$PATH"
bun "$FACTORY_ROOT/scripts/doctor.ts"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items local-files
```

Doctor should show read-only lifecycle ready. Forge and remote work items remain
**Needs setup**; that is expected. The generic install is a read-only bootstrap:
it can groom and create local keys such as `LOCAL-1`, but draft, execute, and
auto stay blocked until a host adapter verifies its denial hook. Reinstall with
`--adapter cursor`, `--adapter claude-code`, `--adapter claude-desktop`, or `--adapter codex`, then rerun doctor. Execute also
cannot open a pull request until you add a forge provider.

`.delivery/work-items.json` looks like:

```json
{
  "version": 1,
  "provider": { "id": "local-files", "kind": "local-files" },
  "confirmed": true
}
```

## GitHub pull requests and GitHub issues

```bash
export GITHUB_TOKEN="ghp_…"   # or GH_TOKEN / GH_TOKEN_FILE / ~/github-token / gh auth login
bash adapters/cursor/install.sh --provider github
export FACTORY_ROOT="${CURSOR_SKILLS_DIR:-$HOME/.cursor/skills}/_factory"
bun "$FACTORY_ROOT/scripts/doctor.ts"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items github
```

Doctor should list `github-forge`, `github-tracker`, and **GitHub credential**
under Ready now when PATH and the token are present. It must not ask for
GitLab tools.

Reload Cursor after install so the verified `hooks.json` hook loads. Doctor
should then show Mutation guard as ready for mutating stages.

## GitLab merge requests and GitLab issues

```bash
export GITLAB_TOKEN="glpat-…"
bash adapters/claude-code/install.sh
export FACTORY_ROOT="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}/_factory"
bun "$FACTORY_ROOT/scripts/doctor.ts"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items gitlab
```

The Claude wrapper already selects GitLab. Self-hosted GitLab also needs
`GL_HOST` / `GL_PROJECT` when origin is not enough. See
[`providers/gitlab/README.md`](../providers/gitlab/README.md).

## GitHub pull requests and Jira tickets

```bash
export GITHUB_TOKEN="ghp_…"
export JIRA_SITE="https://example.atlassian.net"
export JIRA_EMAIL="you@example.com"
export JIRA_API_TOKEN="…"
./install.sh --skills-dir /path/to/skills \
  --adapter claude-code \
  --provider github --provider jira
bun "$FACTORY_ROOT/scripts/doctor.ts"
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items jira --setting project=DEL
```

Doctor should show GitHub forge tools plus `jira-tracker` and both
credentials. Confirm **jira**, not github, as the work-item provider. The
project key belongs to the repository, so run init with `--setting project=`
in each repository; one machine can serve several projects.

## From green review through merge

Continue or resume the lifecycle with:

```text
/delivery auto <KEY>
```

Before merge, delivery checks the pipeline for the exact change head. If it is
still running, delivery subscribes to a completion event when the host supports
that and ends the turn. Otherwise it leaves the same command as the resume
instruction. A green pipeline returns the change to the land gate: once you
approve it on the forge, auto squash-merges it at that exact head.

After it merges, run `/delivery auto <KEY>` again if no event wakes the run.
Delivery reads the merged revision and checks that exact commit on the default
branch. Only a passing result proceeds to archive, deployment verification, and
retro. Do not run archive early based only on the pre-merge pipeline.

For example, if the merged revision fails because its changed configuration is
invalid, delivery may open a new draft recovery change when the repair is inside
the approved contract and attempt budget. If a runner outage caused the failure,
delivery escalates with the failed checks and evidence instead of changing code
or blindly retrying the provider job.

## A review round, start to finish

Say ABC-42's first review posts three comments: two bugs and a question.

1. `/delivery auto ABC-42` runs address comments. For each bug it commits a
   failing test, then the fix (formatted, with any spec update in the same
   commit). It answers the question on its thread. Then it runs tests, lint,
   and typecheck across the branch and leaves the merge request draft. It
   does not review its own fixes.
2. The next review asks `review-scope.ts` what to read. The fixes touched two
   files the first review covered, about 60 lines, nothing sensitive, so it
   reviews only the change since that review and confirms both earlier bugs
   are fixed.
3. Suppose that review finds a third bug, and the comment assessor labels it
   with the same assumption as one of the first two, say
   `field-calls-found-by-pattern`. Address comments stops patching. It states
   the premise, checks it once, and either replaces the approach (code and
   spec together) or stops and asks you with the options. If the same label
   appears again after that, the run stops.
4. If instead the fix had added a new file or changed `package.json`, the
   next review would read the whole change again.

## Choosing a level

A quick copy fix on one ticket, where cost matters more than time:

```text
/delivery auto min ABC-1234
```

Two workers, one repair attempt, two review rounds. If a gate fails twice or
review needs a third round, the run stops and asks you instead of spending
more. Review still runs every lens the change's risk calls for.

An urgent epic with six independent tickets:

```text
/delivery auto max docs/prd/checkout-redesign.md
```

After you approve the plan, all six tickets start at once (up to eight),
each with a frontier implementer and every review lens. The level is part of
the approved plan, so resuming later with `/delivery auto ABC-2001` keeps
`max`. Typing `/delivery auto min ABC-2001` stops and names the level the
plan was approved at.

Keep `max` but run fewer workers because the machine is small:

```bash
export MAX_PARALLEL_WORKTREES=3
```

Then `/delivery auto max ...` runs three workers at once with every other
`max` setting. `DELIVERY_LEVEL=max bun "$FACTORY_ROOT/scripts/config.ts"`
shows the effective values and lists `MAX_PARALLEL_WORKTREES` under
`overrides`.

## Claude Desktop (read-only Chat/Cowork or full-lifecycle local Code)

Install into your Claude Desktop skills folder (no Claude CLI, daemon restart,
or preload needed):

```bash
bash adapters/claude-desktop/install.sh --provider github
export FACTORY_ROOT="${DELIVERY_DESKTOP_SKILLS_DIR:-$HOME/.claude/skills}/_factory"
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

Without a local Code hook file, doctor shows the `read-only` profile ready for
discovery, grooming, status, and review briefings, and mutating stages print a
handoff brief. When a local Code hook file exists, the installer verifies its
denial hook and enables `full-lifecycle`. See
[`adapters/claude-desktop/README.md`](../adapters/claude-desktop/README.md).

## Cursor Cloud Agent VM (mounted user store)

Install once into the persistent user store:

```bash
bash adapters/cursor/install-store.sh --provider gitlab
```

On each fresh Cloud Agent VM that mounts `/cursor/stores/user/skills` without a
VM-local `~/.cursor/hooks.json`, bootstrap the local mutation guard before
running mutating stages:

```bash
export FACTORY_ROOT="${CURSOR_AGENT_STORE:-/cursor/stores/user/skills}/_factory"
bun "$FACTORY_ROOT/scripts/cursor-store-hook.ts" bootstrap "$FACTORY_ROOT"
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

## Export a read-only structured view

Generate a schema-checked JSON snapshot for run status, a code review, or
release readiness without mutating repository state:

```bash
bun "$FACTORY_ROOT/scripts/view-export.ts" status <repo-root> --run <run-id>
bun "$FACTORY_ROOT/scripts/view-export.ts" review <repo-root> --mr <iid> --head <head-sha>
bun "$FACTORY_ROOT/scripts/view-export.ts" readiness <repo-root> --mr <iid> --head <head-sha>
```

The command exits 0 when the evidence is complete and exits 3 (leaving the
verdict empty) when evidence is missing, stale, or malformed. See
[Reference](reference.md#structured-view-exports).

## Scaffold project skills and run `/delivery research`

Opt in to the three portable target-repo project skills during init, edit out
their `[...]` placeholders for your codebase, and verify calibration:

```bash
bun "$FACTORY_ROOT/scripts/delivery-init.ts" --work-items local-files \
  --scaffold-project-skills --confirm-project-skills
bun "$FACTORY_ROOT/scripts/project-skills.ts" check .
```

Then pressure-test a new idea read-only before committing engineering effort:

```text
/delivery research Replace polling with SSE in the session monitor
```

Validate a standalone decision memo or inspect what downstream stages load from
the default branch:

```bash
bun "$FACTORY_ROOT/scripts/project-skills.ts" check-memo /tmp/decision-memo.md
bun "$FACTORY_ROOT/scripts/project-skills.ts" load-default .
```
