# Proposal: Zero-friction install, SemVer Bun compatibility, express init, and concise README

## Why

First-time operators currently face avoidable onboarding friction: `install.sh` and `doctor.ts` flag any Bun version other than exact `1.4.2` as a setup failure; all host adapter wrappers hardcode `--provider gitlab`; GitHub and GitLab credentials both fall back to `~/token` and silently collide; `/delivery init` walks users through five mandatory sequential prompts even for local-only use; and `README.md` is a 955-line reference wall that buries quick-start value. Smoothing these five edges cuts time-to-first-run from minutes to seconds without loosening a single safety or consent invariant.

## What Changes

- Update `factory/scripts/bun-runtime.ts`, `install.sh`, and `doctor.ts` to accept any tested SemVer-compatible Bun (`>=1.4.2 <2.0.0`) as Ready on developer machines while keeping `.gitlab-ci.yml` pinned to `1.4.2` and failing closed on Bun `<1.4.2` or `>=2.0.0`.
- Remove the hardcoded `--provider gitlab` default from `adapters/cursor/install.sh`, `adapters/cursor/install-plugin.sh`, `adapters/claude-code/install.sh`, and `adapters/codex/install.sh`; default to generic local-files unless `--provider <name>` is passed (or selected interactively by a TTY prompt).
- Deprecate and remove the shared `~/token` fallback collision between GitHub and GitLab in `factory/scripts/provider-contract.ts`, replacing it with distinct `~/github-token` / `~/gitlab-token` fallbacks plus read-only detection of active `gh auth status` / `glab auth status` CLI sessions.
- Add `/delivery init --quick` (and `delivery-init.ts --quick`) that detects available work-item options (including git remote hints presented strictly as an unconfirmed suggestion), asks for **one** explicit work-item confirmation, writes `.gitignore` and `.delivery/work-items.json`, and skips optional board-map, worktree-files, and sandbox prompts until requested.
- Rewrite `README.md` into a concise, scannable landing page (~150–200 lines) showcasing value proposition, benchmark results, one-line install, Quick vs. Full lifecycle overview, and links into `docs/` (moving detailed prose into `docs/workflow.md` and `docs/reference.md` with zero lost content).

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `seamless-onboarding`: SemVer Bun range check on operator machines, neutral adapter wrapper defaults, non-colliding forge credential resolution, `--quick` single-confirmation init, and concise root README.

## Impact

- Updates `install.sh`, `factory/scripts/bun-runtime.ts`, `factory/scripts/doctor.ts`, `factory/scripts/delivery-init.ts`, `factory/scripts/provider-contract.ts`, `adapters/*/install*.sh`, `skills/delivery/workflows/setup.md`, `README.md`, and `docs/`.
- Preserves explicit operator consent for work-item provider selection (`work-item-config.ts` still refuses to infer a provider from remotes or tokens without confirmation).
- Existing explicit `--provider gitlab` invocations and `GITHUB_TOKEN`/`GITLAB_TOKEN`/`GH_TOKEN_FILE`/`GL_TOKEN_FILE` configurations continue working unchanged.

## Out of Scope

- Packaging a standalone `delivery` CLI binary or `bunx` installer (covered by `ROAD-5`).
- Declarative third-party `provider.json` schema changes (covered by `ROAD-9`).
