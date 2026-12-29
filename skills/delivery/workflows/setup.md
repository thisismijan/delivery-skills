# Setup

- **Doctor** is read-only. First record every host integration tool this
  session exposes (server name and tool name, including tools that only offer
  authentication) to `.delivery/runtime/mcp-inventory.json` with
  `bun "${FACTORY_ROOT}/scripts/mcp-inventory.ts" write "$(git rev-parse --show-toplevel)" <inventory.json>`.
  Then run `bun "${FACTORY_ROOT}/scripts/doctor.ts"` in the target repository
  and print its complete Ready now, Needs setup, Host limitation, and
  Human-owned report. Doctor treats authenticated session tools as a live
  forge or tracker transport when they map the portable operations.
- **Quick initialize (`/delivery init --quick`)** gates `init`, runs
  `bun "${FACTORY_ROOT}/scripts/delivery-init.ts" --quick` to list work-item
  options (any remote hint is informational, never auto-selected), waits for
  explicit confirmation, then runs
  `bun "${FACTORY_ROOT}/scripts/delivery-init.ts" --quick --work-items <provider-id>`
  to update `.gitignore`, `.delivery/work-items.json`, and (read-only)
  `.delivery/toolchain.json`, skipping optional placement, board-map,
  worktree-file, and sandbox prompts until `/delivery init` is run later.
- **Initialize** is an explicit local mutation. First gate `init` with
  `${FACTORY_ROOT}/runtime-manifest.json`. Run `work-item-config.ts options`,
  explain the available choices with the Human decision brief (`reference/decision-brief.md`), and wait for
  explicit confirmation. Then run
  `bun "${FACTORY_ROOT}/scripts/delivery-init.ts" --work-items <provider-id>`.
  Use `--replace` only after explicit confirmation of a changed choice. Init may
  add `.delivery/` and `.review/` to `.gitignore` and persist
  `.delivery/work-items.json`; it creates no remote resource or work item.
  Optionally detect `.delivery/toolchain.json` (read-only) with
  `--detect-toolchain` or `scripts/toolchain-profile.ts detect "<repoRoot>" --write`
  after confirmation.
  Run `bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" discover "<repoRoot>"`
  to detect an existing verify recipe, or offer `--scaffold-verify` (host-neutral
  `.delivery/verify.md`).
  Run `bun "${FACTORY_ROOT}/scripts/governance-check.ts" audit "<repoRoot>"`
  to check `CODEOWNERS` coverage; if missing, offer `--scaffold-codeowners <@owner>`
  after explicit confirmation to write the forge-appropriate `CODEOWNERS` path.
  Run `bun "${FACTORY_ROOT}/scripts/project-skills.ts" discover "<repoRoot>"`
  to check target-repo `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`;
  if missing, offer `--scaffold-project-skills --confirm-project-skills` after
  explicit confirmation, then run a short calibration interview to replace
  template placeholders with concrete invariants, metrics, and eval commands.
  Then ask where created work items should land. Show the provider's placement
  settings from its README (assignee, sprint/milestone) and record each choice
  with
  `bun "${FACTORY_ROOT}/scripts/delivery-init.ts" --work-items <provider-id> --setting <key>=<value>`.
  When they keep the defaults, record nothing.
  Then map the board. Pick one existing ticket and run
  `bun "${FACTORY_ROOT}/scripts/board-status.ts" propose "<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json" <work-item-key>`.
  Show board columns, proposed phases (`ready`, `in-progress`, `in-review`,
  `done`), and ambiguous or unresolved phases with the Human decision brief
  (`reference/decision-brief.md`). Never pick a column for
  an unresolved phase yourself. After confirmation, save under `approval` via
  `bun "${FACTORY_ROOT}/scripts/board-status.ts" confirm "<repoRoot>" <board-map.json>`.
  When `propose` fails or they decline, record that tickets will not move;
  every sync then skips.
  Then ask which gitignored files (such as `.env`) to copy into worker
  worktrees. Run
  `bun "${FACTORY_ROOT}/scripts/worktree-files.ts" propose "<repoRoot>"` and show
  candidate paths; never show their contents. Save exact operator-named paths
  under `approval` via
  `bun "${FACTORY_ROOT}/scripts/worktree-files.ts" confirm "<repoRoot>" <worktree-files.json>`.
  When none are named, write nothing.
  Then ask whether parallel workers should run in containers. When yes, draft
  `.delivery/sandbox.json`: `engine` (`docker` or `podman`), local `image` with
  `sleep`, git, CLI agent, and mutation guard, `network` (`none`, or `open` if
  accepted), `env` (variable names, never their values), `setup` (install argv
  lists), and `worker` (headless `/delivery auto {key}`). Show the draft, save
  under `approval` via
  `bun "${FACTORY_ROOT}/scripts/sandbox-run.ts" confirm "<repoRoot>" <sandbox.json>`
  and `bun "${FACTORY_ROOT}/scripts/sandbox-run.ts" check "<repoRoot>"`. When
  they decline, write nothing.

## Never

- Never pick a work-item provider, a placement setting, a board column, a
  worktree file, or a sandbox setting for the operator.
- Never show the contents of a candidate worktree file.
- Never create a remote resource or a work item during setup.
- Never modify remote branch protection settings during setup or doctor.

## Terminal stops

- A failed `init` gate stops with its remedy and changes nothing.
- A confirmed sandbox that fails `check` is reported as it is; auto later
  refuses to fan out without it rather than run workers unsandboxed.

## Ledger writes

None. Setup writes only `.delivery/work-items.json`, `.delivery/toolchain.json`,
`.delivery/verify.md` (opt-in), `CODEOWNERS` (opt-in),
`.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`
(opt-in), the board map,
`.delivery/worktree-files.json`, and `.delivery/sandbox.json`, each with the
operator's exact words where it records a choice.
