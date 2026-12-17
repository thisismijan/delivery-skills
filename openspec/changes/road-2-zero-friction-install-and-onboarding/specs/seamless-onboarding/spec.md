# Spec Delta

## Purpose

Eliminate first-run installation and onboarding friction while preserving explicit work-item consent, credential isolation, and CI determinism.

## MODIFIED Requirements

### Requirement: Compatible Bun runtime detection on operator machines
`bun-runtime.ts`, `install.sh`, and `doctor.ts` SHALL treat any Bun version matching `>= <packageManager version>` within the same major version as Ready on operator machines, while failing closed on missing, older, malformed, or next-major Bun versions. CI workflows SHALL remain pinned to the exact `packageManager` version.

#### Scenario: Newer compatible minor or patch Bun version passes doctor as Ready
- **GIVEN** `factory/package.json` specifies `bun@1.4.2` and the operator machine has Bun `1.4.5` or `1.6.0`
- **WHEN** `bunRuntimeDetail` and `doctor.ts` evaluate the runtime
- **THEN** `Bun runtime` reports `Ready now` and `fullLifecycleReady` is not blocked by the newer compatible version

#### Scenario: Older or next-major Bun version fails closed as Needs setup
- **GIVEN** `factory/package.json` specifies `bun@1.4.2` and the operator machine has Bun `1.4.1` or `2.0.0`
- **WHEN** `bunRuntimeDetail` and `doctor.ts` evaluate the runtime
- **THEN** `Bun runtime` reports `Needs setup` with the exact install command

### Requirement: Neutral adapter wrapper defaults and non-colliding forge credentials
Host adapter install wrappers SHALL NOT hardcode `--provider gitlab` when the caller omits `--provider`, and GitHub and GitLab credential detection SHALL NOT share `~/token`.

#### Scenario: Adapter wrapper installs generic pack when no provider flag is given
- **GIVEN** an operator runs `adapters/cursor/install.sh`, `adapters/claude-code/install.sh`, or `adapters/codex/install.sh` with no `--provider` argument
- **WHEN** the wrapper invokes `install.sh`
- **THEN** the resulting `runtime-manifest.json` does not force `gitlab` capabilities and leaves `local-files` immediately usable

#### Scenario: Dedicated token files prevent GitHub and GitLab credential collision
- **GIVEN** only `~/token` exists on disk and neither `GITHUB_TOKEN` nor `GITLAB_TOKEN` is set
- **WHEN** `githubCredentialPresent` and `gitlabCredentialPresent` probe credentials
- **THEN** neither provider treats the ambiguous `~/token` file as its credential and `doctor.ts` prints a non-secret migration notice

### Requirement: Express single-confirmation repository initialization
`delivery-init.ts` and `/delivery init` SHALL support `--quick` to confirm a work-item provider and initialize `.gitignore` and `.delivery/work-items.json` in one step without prompting for board mapping, worktree files, or sandbox configuration.

#### Scenario: Quick init still requires explicit work-item confirmation
- **GIVEN** a git repository with a GitHub origin remote and no `.delivery/work-items.json`
- **WHEN** `delivery-init.ts --quick` runs without `--work-items`
- **THEN** it lists available options (with a non-authoritative remote hint) and exits non-zero without writing `.delivery/work-items.json`

#### Scenario: Quick init with explicit work-item choice completes in one step
- **GIVEN** a git repository with no `.delivery/work-items.json`
- **WHEN** `delivery-init.ts --quick --work-items local-files` runs
- **THEN** it adds `.delivery/` and `.review/` to `.gitignore`, writes `.delivery/work-items.json`, skips optional setup prompts, and exits `0`
