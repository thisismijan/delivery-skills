# Delivery

A portable software-delivery skill pack for any LLM or agent runtime that loads
skills and satisfies a small capability contract. Workflow rules, deterministic
gates, and safety invariants are runtime-independent; host adapters, forges,
trackers, and spec tools are optional overlays.

- **One command to remember:** `/delivery` routes empirical research, discovery,
  grooming, specs, tests-first implementation, dual review, exact-revision CI
  monitoring, release readiness, archive, post-merge verification, and retro.
- **Fail-closed safety kernel:** Every stage loads
  [`skills/delivery/SDLC-CONSTITUTION.md`](skills/delivery/SDLC-CONSTITUTION.md)
  (policy kernel) and verifies the frozen run contract at
  `.delivery/runs/<id>.run-contract.json`. Mutating stages require a verified
  denial hook (`full-lifecycle` profile); read-only hosts run research,
  discovery, grooming, status, and review briefings safely with handoff briefs.
- **Zero-lock-in portability:** Starts locally with `local-files` and no remote
  service; overlay any forge or tracker when ready.

## Benchmark results

End-to-end 8-model benchmark across 12 tickets in Python, TypeScript, and Java,
scored 70% on hidden acceptance tests and 30% on blind code-quality judging
(after the red-gate scaffold fix; full methodology and transcripts in
[`benchmarks/delivery-2026-11-24/README.md`](benchmarks/delivery-2026-11-24/README.md)):

| Rank | Model | Score | Hidden tests | Tickets fully correct | Holdout approved | Est. cost / ticket |
|------|-------|-------|--------------|-----------------------|------------------|--------------------|
| 1 | Sonnet 5.5 | 96.0 | 164/164 (100%) | 12/12 | 12/12 | $0.89 |
| 2 | Gemini 4 Neon | 95.0 | 164/164 (100%) | 12/12 | 12/12 | $2.53 |
| 3 | Opus 5.5 | 95.0 | 164/164 (100%) | 12/12 | 12/12 | $2.71 |
| 4 | Kimi K3 | 92.5 | 164/164 (100%) | 12/12 | 12/12 | $4.17 |
| 5 | GPT-5.6 Sol | 91.8 | 164/164 (100%) | 12/12 | 9/12 | $5.27 |
| 6 | GLM 5.2 | 88.2 | 163/164 (99%) | 11/12 | 12/12 | $2.89 |
| 7 | Composer 2.5 | 88.0 | 164/164 (100%) | 12/12 | 12/12 | $2.05 |
| 8 | GPT-5.6 Terra | 83.6 | 152/164 (93%) | 11/12 | 9/12 | $2.16 |

## Install

Requires Bun `>=1.4.2 <2.0.0` on operator machines (CI stays pinned to `1.4.2`).

```bash
git clone https://gitlab.com/Sheikh.Ahmed1/delivery.git
cd delivery
./install.sh --skills-dir .agents/skills
# Optional host adapter and provider overlays:
# ./install.sh --skills-dir /path/to/skills --adapter <name> --provider <name>
```

`--skills-dir` is required; the installer never infers a host or forces a remote
forge. Host adapter wrappers install the generic `local-files` pack by default
and forward any `--provider` flags you pass. See
[`adapters/README.md`](adapters/README.md) for host wrappers and multi-host
sync, and [`providers/README.md`](providers/README.md) for forge and tracker
overlays.

## Quick start

Reload the host session, enter the target git repository, and diagnose:

```bash
export FACTORY_ROOT="/path/to/skills/_factory"
bun "$FACTORY_ROOT/scripts/doctor.ts"
```

### Quick vs. Full initialization

| Mode | Command | What it does |
|------|---------|--------------|
| **Quick** | `bun "$FACTORY_ROOT/scripts/delivery-init.ts" --quick --work-items local-files` (or `/delivery init --quick`) | Lists available options (with a non-authoritative remote hint if `origin` matches a forge, never auto-selected), requires one explicit work-item confirmation, updates `.gitignore`, writes `.delivery/work-items.json`, and skips optional prompts. |
| **Full** | `/delivery init` | Adds tracker placement settings (`assignee`, `sprint`/`milestone`), board-column mapping, worktree-copied ignored files, optional container sandbox setup, and opt-in target-repo project skills (`--scaffold-project-skills --confirm-project-skills` for `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`). |

Start working:

```text
/delivery help
/delivery doctor
/delivery status
/delivery research <idea>
/delivery monitor [--port <port>]
/delivery <idea, PRD path, or epic key>
/delivery auto max <idea, PRD path, or key>
```

Plain-language prompts (such as "what is the status of this run?") route
deterministically via `entry-route.ts`, multi-repo parent workspaces list
candidates via `workspace-repos.ts`, and `/delivery monitor` runs a read-only
loopback dashboard across all seven session providers (`delivery`,
`cursor-cloud`, `claude-code`, `claude-desktop`, `codex-cli`, `cursor-cli`, and
`cursor-ide`).

## Workflow & Levels

One approved groomed plan is the single routine delivery authorization for a
run:

1. **Research & Shape (`research`, `discover`, `triage`, `groom`)** — test new
   asks read-only against standing `/design-principles` and `/project-goals`
   with live primary sources or scratch spikes and a validated max-6-line
   `SHIP` / `REJECT` / `SPIKE MORE` decision memo, split deterministic vs.
   judgment work, confirm trade-offs before seeing the agent's recommendation,
   and freeze an atomic ticket plan.
2. **Build (`draft`, `execute`)** — author OpenSpec scenarios aligned with
   default-branch `/design-principles` and `/project-goals`, challenge the
   approach, pin untested legacy files with characterization tests, prove new
   tests fail red, implement to green (with default-branch project skills in
   context), pass plan drift, risk zones, and `bar-guard.ts`, and open a
   non-draft change (`/delivery quick` still gates on independent holdout review
   before opening a draft change).
3. **Review & ship (`review`, `address`, `ship`)** — run `/code-review-max`
   lenses + `/mr-review` (loading default-branch `REVIEW.md` and project skills
   tamper-resistantly), check calibrated subsystem scorecards at readiness, keep
   unprovable candidates as `needs-validation` items until a human acknowledges
   them, and monitor exact-head CI without polling. **Human approves; auto
   lands** once the exact head is green, readiness gave GO, and reviewers have
   settled.
4. **After merge (`archive`, `verify`, `retro`, `improve`)** — monitor the exact
   merged default-branch revision, archive specs, verify baselines and
   `/project-goals` pass bars, write a learning postmortem (including 1-line
   calibration/pruning proposals for `/design-principles` and `/project-goals`),
   and gate any skill improvement on paired evaluation and explicit operator
   approval.

Full lifecycle diagram, review loop, skill efficiency helpers, and spend
controls live in [`docs/workflow.md`](docs/workflow.md).

### Levels

Set run spend in one word after the verb (`min`, `standard`, or `max`):

| Level | Workers at once | Fix attempts | Review rounds | Review lenses | Implementer |
|-------|-----------------|--------------|---------------|---------------|-------------|
| `min` | 2 | 1 | 2 | Size alone never adds lenses | Standard tier; frontier when the change is justified as complex |
| `standard` | 4 | 2 | 3 | Measured from the diff | Standard tier; frontier when the change is justified as complex |
| `max` | 8 | 3 | 4 | Every lens on every change | Frontier |

Override one cap with `MAX_PARALLEL_WORKTREES` (default 4, 2 at `min` and 8 at
`max`), `MAX_FIX_ATTEMPTS`, or `MAX_REVIEW_ROUNDS`. Run spend tracking
(`BUDGET_MODE`, defaults to `report`) and diagnostic shadow profiling
(`ROUTING_PROFILING`, defaults to `off`) are configured independently; see
[`docs/workflow.md`](docs/workflow.md) and
[`docs/reference.md`](docs/reference.md).

## Core guarantees

- **Fail-closed gates:** Missing, malformed, stale, or ambiguous evidence stops
  the run instead of guessing.
- **Independent tests & holdout:** New tests must fail red before code is
  written, and every change passes an independent holdout review before opening
  a draft change.
- **Risk-scaled review & safety floors:** Sensitive surfaces (`Data`,
  `Contract`, `Config`, `Auth`, `Crypto`, `Infra`), dependency edits, one-way
  changes, and owner-drawn red zones in `.delivery/zones` always run all review
  lenses and stay on the frontier safety floor.
- **Tamper-resistant target-repo project skills:** Optional per-repo
  `.agents/skills/{design-principles,project-goals,empirical-research}/SKILL.md`
  blueprints are scaffolded only on explicit confirmation and loaded strictly
  from the default branch during `draft`, `execute`, `review`, `ship`, and
  `verify` (`scripts/project-skills.ts load-default`), ignoring feature-branch
  and working-tree edits while keeping `SDLC-CONSTITUTION.md` authoritative.
- **Isolated credentials & safe state:** GitHub and GitLab use dedicated
  `~/github-token` and `~/gitlab-token` fallbacks (or env tokens / authenticated
  CLI sessions) — never a shared `~/token`. Ledgers use compare-and-swap
  generations, parallel workers write isolated journals, and published review
  notes are jailed to `.review/`.
- **Human-owned boundaries:** Humans always own change approval, ungated merges,
  tracker close/reopen/backwards transitions, release-risk acceptance,
  failed-gate overrides, and live-skill install or rollback.

## Documentation

Start at [`docs/README.md`](docs/README.md) for the full map:

- [`docs/getting-started.md`](docs/getting-started.md) — First install, desktop
  `PATH`, Bun compatibility, doctor, and quick/full init
- [`docs/workflow.md`](docs/workflow.md) — Full SDLC diagram, review loop,
  levels, skill efficiency, cost controls, and host differences
- [`docs/reference.md`](docs/reference.md) — Scripts, environment variables,
  constitution & run contracts, capabilities, credentials, and artifacts
- [`docs/examples.md`](docs/examples.md) — Local files, remote stacks, and
  structured view exports
- [`docs/security.md`](docs/security.md) &
  [`docs/troubleshooting.md`](docs/troubleshooting.md) — Security model,
  credentials, sandbox isolation, and remedies
- [`adapters/README.md`](adapters/README.md) &
  [`providers/README.md`](providers/README.md) — Host adapters, multi-host sync,
  and forge/tracker providers

## Tests

See [`CONTRIBUTING.md`](CONTRIBUTING.md):

```bash
cd factory
bun install --frozen-lockfile
bun run check
bun run test
```
