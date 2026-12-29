# forge-governance

## Purpose

Define forge-agnostic read-only default-branch protection lookup across GitHub and GitLab, repository `CODEOWNERS` coverage auditing, advisory `/delivery doctor` checks, and opt-in `CODEOWNERS` scaffolding during `/delivery init`.

## Requirements

### Requirement: Read-only default-branch protection lookup across GitHub and GitLab

`factory/scripts/forge-provider.ts` SHALL expose a strictly read-only `branch-protection` operation accepting `{ branch?: string }` (defaulting to the repository's default branch) and returning a normalized version-1 envelope containing `provider`, `branch`, `accessible`, `protected`, `directPushRestricted`, `forcePushBlocked`, `requiresReview`, `requiresChecks`, and optional `note`. Both `providers/github/github-forge.ts` and `providers/gitlab/gitlab-forge.ts` SHALL implement `branch-protection` using read-only `GET` requests only, never mutating remote branch protection settings. When credentials are missing, token scope is insufficient (HTTP 401/403), or repository plan/visibility hides protection rules (HTTP 404), the adapter SHALL return `{ accessible: false, protected: false, directPushRestricted: null, forcePushBlocked: null, requiresReview: null, requiresChecks: null, note }` cleanly without crashing callers.

#### Scenario: Protected default branch reports normalized protection flags across GitHub and GitLab

- **GIVEN** a configured GitHub or GitLab repository whose default branch blocks direct pushes and force-pushes and requires review and CI status checks
- **WHEN** `branch-protection` runs via `forge-provider.ts` or the provider adapter
- **THEN** only HTTP `GET` requests are issued
- **AND** the normalized result reports `accessible: true`, `protected: true`, `directPushRestricted: true`, `forcePushBlocked: true`, `requiresReview: true`, and `requiresChecks: true`

#### Scenario: Insufficient token scope or plan limit degrades gracefully to an advisory result

- **GIVEN** a GitHub or GitLab repository where reading branch protection returns HTTP 403/404 or credentials are unavailable
- **WHEN** `branch-protection` runs
- **THEN** it returns `accessible: false`, `protected: false`, `null` for all four protection booleans, and a plain advisory `note` without throwing

### Requirement: Repository CODEOWNERS discovery and sensitive-path coverage audit

`factory/scripts/governance-check.ts` and `/delivery doctor` SHALL discover `CODEOWNERS` at root (`CODEOWNERS`), `.github/CODEOWNERS`, `.gitlab/CODEOWNERS`, or `docs/CODEOWNERS`, parse non-comment ownership rules (including GitLab `[Section]` headers and last-match semantics), and audit coverage of five sensitive governance categories: `.delivery/`, CI configuration (`.github/workflows/`, `.gitlab-ci.yml`), host hook or settings folders (`.claude/`, `.cursor/`, `.codex/`, `adapters/`), `REVIEW.md`, and check scripts (`scripts/`, `factory/scripts/`). Missing `CODEOWNERS` or uncovered categories SHALL be reported as advisory `Needs setup` items (`required: false`) without blocking doctor readiness or mutating stages.

#### Scenario: Missing CODEOWNERS or uncovered sensitive paths report advisory Needs setup

- **GIVEN** a repository with no `CODEOWNERS` file or with a `CODEOWNERS` file missing one or more of `.delivery/`, CI configuration, hook/settings folders, `REVIEW.md`, or check scripts
- **WHEN** `auditCodeowners` or `/delivery doctor` runs
- **THEN** it reports the discovered `CODEOWNERS` path (or `null`), lists missing categories, and emits an advisory `Needs setup` check (`required: false`)
- **AND** `readOnlyReady` and `fullLifecycleReady` remain unblocked

#### Scenario: Complete CODEOWNERS coverage reports Ready now and distinguishes explicit rules from wildcard fallback

- **GIVEN** a repository with a `CODEOWNERS` file covering all five governance categories explicitly or via a `*` fallback rule
- **WHEN** `auditCodeowners` or `/delivery doctor` runs
- **THEN** it reports all categories covered, indicates whether coverage is explicit or wildcard-only, and reports `Ready now`

### Requirement: Advisory default-branch protection check in doctor

`/delivery doctor` SHALL include an advisory `Default-branch protection` check (`required: false`) that reports `Ready now` when the default branch is protected with direct pushes restricted, force-pushes blocked, review required, and CI checks required, and reports advisory `Needs setup` when unprotected, partially protected, inaccessible due to token scope, or when no forge provider/credentials are configured. When no executable forge adapter or credentials are present, the check SHALL complete immediately without network calls or hanging.

#### Scenario: Unprotected or scope-restricted default branch reports advisory Needs setup without failing doctor

- **GIVEN** a repository whose default branch is unprotected, allows direct/force pushes, lacks review or CI gates, or returns `accessible: false`
- **WHEN** `/delivery doctor` runs
- **THEN** it emits an advisory `Needs setup` item naming the protection gaps or scope limitation
- **AND** `doctor.ts` exit code and readiness flags are unaffected

### Requirement: Opt-in CODEOWNERS scaffolding in /delivery init with explicit confirmation

`/delivery init` (`factory/scripts/delivery-init.ts` and `skills/delivery/workflows/setup.md`) SHALL detect existing `CODEOWNERS` files read-only and offer opt-in scaffolding via `--scaffold-codeowners` with explicit operator confirmation. Scaffolding SHALL write `.github/CODEOWNERS` for GitHub, `.gitlab/CODEOWNERS` for GitLab, or root `CODEOWNERS` when the forge is unknown, refuse to overwrite an existing `CODEOWNERS` file unless `--force` / `--force-codeowners` is explicitly passed, fail closed on path traversal or symlinks, and never modify remote branch protection settings.

#### Scenario: Operator opts into CODEOWNERS scaffolding during /delivery init

- **GIVEN** an operator running `/delivery init` in a repository without `CODEOWNERS`
- **WHEN** they opt in with `--scaffold-codeowners` and explicit confirmation (owner handles or `--confirm-codeowners` for the marked `@owner` placeholder)
- **THEN** init writes the forge-appropriate `CODEOWNERS` file covering all five governance categories
- **AND** refuses overwrite on a subsequent run without `--force-codeowners`
- **AND** performs zero remote branch protection API mutations
