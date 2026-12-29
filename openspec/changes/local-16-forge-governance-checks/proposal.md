# Proposal: Add forge-agnostic CODEOWNERS and default-branch protection checks to doctor and init

## Why

Repository-local hooks do not load in every cloud or remote execution environment, so forge-enforced governance (`CODEOWNERS` and default-branch protection) is the deterministic backstop protecting `.delivery/` policy state, CI workflows, host hook/settings folders, `REVIEW.md`, and verification scripts. Checking both across GitHub and GitLab gives operators clear advisory visibility during `/delivery doctor` and `/delivery init` without locking to one forge or mutating remote forge settings.

## What Changes

- Add a strictly read-only `branch-protection` operation to `factory/scripts/forge-provider.ts` (`FORGE_OPERATIONS`, `BranchProtectionForgeInput`, `ForgeBranchProtection`), `factory/scripts/mcp-normalize.ts`, `providers/github/github-forge.ts`, and `providers/gitlab/gitlab-forge.ts` with 100% GitHub/GitLab normalized output parity and graceful advisory degradation when token scope, plan limits, or missing credentials prevent reading protection rules.
- Add `factory/scripts/governance-check.ts` (and `factory/scripts/governance-check.test.ts`) implementing:
  1. Read-only `CODEOWNERS` discovery (`CODEOWNERS`, `.github/CODEOWNERS`, `.gitlab/CODEOWNERS`, `docs/CODEOWNERS`) and rule parsing (comments, GitLab `[Section]` headers, last-match semantics, wildcard `*` vs explicit path coverage) across five sensitive governance categories: `.delivery/`, CI configuration (`.github/workflows/`, `.gitlab-ci.yml`), host hook/settings folders (`.claude/`, `.cursor/`, `.codex/`, `adapters/`), `REVIEW.md`, and check scripts (`scripts/`, `factory/scripts/`).
  2. Safe opt-in `CODEOWNERS` scaffolding (`scaffoldCodeowners`) selecting `.github/CODEOWNERS` for GitHub, `.gitlab/CODEOWNERS` for GitLab, or root `CODEOWNERS` when forge is unknown/custom, requiring explicit operator confirmation, refusing overwrite without `--force`, and failing closed on path traversal or symlinks.
  3. Advisory default-branch protection evaluation (`evaluateBranchProtection`, `queryBranchProtection`, `governanceDoctorChecks`) turning normalized `ForgeBranchProtection` evidence into non-blocking `DoctorCheck` rows (`required: false`).
- Wire `governanceDoctorChecks` into `factory/scripts/doctor.ts` (`runDoctor`) as advisory `Needs setup` / `Ready now` checks (`required: false`) that stay fast and non-hanging when no forge adapter or credentials are configured.
- Wire read-only `CODEOWNERS` detection and opt-in `--scaffold-codeowners` scaffolding (with explicit operator confirmation and never modifying remote branch protection) into `factory/scripts/delivery-init.ts` and `skills/delivery/workflows/setup.md`, plus workflow spec checks in `skills/delivery/checks/governance-specs.test.ts`.
- Document the read-only `branch-protection` operation in `factory/RUNTIME.md` (within existing cold-start size ceilings) and `docs/reference.md`.

## Capabilities

### New Capabilities

- `forge-governance`: Forge-agnostic read-only default-branch protection lookup across GitHub and GitLab, repository `CODEOWNERS` coverage auditing, advisory doctor reporting, and opt-in `CODEOWNERS` scaffolding during `/delivery init`.

### Modified Capabilities

- None.

## Impact

- Extends `factory/scripts/forge-provider.ts`, `factory/scripts/mcp-normalize.ts`, `providers/github/github-forge.ts`, `providers/github/github-client.ts`, `providers/gitlab/gitlab-forge.ts`, and `providers/gitlab/gitlab-host.ts` with read-only `branch-protection`.
- Adds `factory/scripts/governance-check.ts`, `factory/scripts/governance-check.test.ts`, and `skills/delivery/checks/governance-specs.test.ts`.
- Updates `factory/scripts/doctor.ts`, `factory/scripts/delivery-init.ts`, `skills/delivery/workflows/setup.md`, `factory/RUNTIME.md`, and `docs/reference.md`.
- Zero new runtime dependencies and zero changes to `doctorReadiness` blocking semantics or exit codes.

## Out of Scope

- Modifying remote GitHub or GitLab branch protection rules through any API.
- Making missing `CODEOWNERS` or unreadable branch protection a hard blocker on read-only or mutating stages.
- Host-local sandbox or allow-rule hygiene checks (covered separately by LOCAL-15).
