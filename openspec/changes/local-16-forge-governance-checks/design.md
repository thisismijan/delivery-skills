# Design: Forge-agnostic CODEOWNERS and default-branch protection checks

## Architecture

1. **Read-only `branch-protection` forge operation (`forge-provider.ts`, `mcp-normalize.ts`, `providers/{github,gitlab}/`):**
   - `BranchProtectionForgeInput`: `{ branch?: string }` (strict Zod object; defaults to the repository's default branch when omitted).
   - `ForgeBranchProtection`: `{ version: 1, provider, branch, accessible, protected, directPushRestricted: boolean | null, forcePushBlocked: boolean | null, requiresReview: boolean | null, requiresChecks: boolean | null, note?: string }`.
   - Strictly read-only (never in `MUTATION_OPERATIONS`, `GATED_OPERATIONS`, or `PUBLICATION_OPERATIONS`; adapters issue `GET` requests only).
   - **GitHub (`providers/github/github-forge.ts`):**
     - Resolves default branch via `GET /repos/{owner}/{repo}` when `branch` is omitted.
     - Queries `GET /repos/{owner}/{repo}/branches/{branch}` and `GET /repos/{owner}/{repo}/branches/{branch}/protection`, falling back to `GET /repos/{owner}/{repo}/rules/branches/{branch}` (Repository Rulesets) when classic protection returns 404/403.
     - Normalizes direct-push restriction (`lock_branch`, `restrictions`, `required_pull_request_reviews`, or ruleset `pull_request`/`update` rules), force-push blocking (`allow_force_pushes.enabled !== true` or `non_fast_forward`), review requirement (`required_pull_request_reviews` / `pull_request` rules), and CI checks (`required_status_checks` / `workflows`).
     - On 401/403/404 scope/plan limits or missing credentials, returns `{ version: 1, provider: "github", branch, accessible: false, protected: false, directPushRestricted: null, forcePushBlocked: null, requiresReview: null, requiresChecks: null, note: "<advisory reason>" }` without throwing.
   - **GitLab (`providers/gitlab/gitlab-forge.ts`):**
     - Queries `GET /api/v4/projects/:id` for `default_branch`, `only_allow_merge_if_pipeline_succeeds`, and `approvals_before_merge`.
     - Queries `GET /api/v4/projects/:id/protected_branches/{branch}` (falling back to `GET /api/v4/projects/:id/repository/branches/{branch}` on 404 to distinguish unprotected branches from scope-restricted protected branches) and best-effort read-only `GET /api/v4/projects/:id/approval_rules`.
     - Normalizes `directPushRestricted` (`push_access_levels` all `access_level === 0`), `forcePushBlocked` (`allow_force_push === false`), `requiresReview` (`code_owner_approval_required`, `approvals_before_merge > 0`, or project approval rules), and `requiresChecks` (`only_allow_merge_if_pipeline_succeeds`).
     - On 401/403/404 scope/plan limits or missing credentials, returns the exact same graceful `{ accessible: false, protected: false, ...null, note }` envelope.

2. **Governance auditing and scaffolding (`factory/scripts/governance-check.ts`):**
   - **CODEOWNERS discovery & audit (`auditCodeowners`):**
     - Checks `CODEOWNERS`, `.github/CODEOWNERS`, `.gitlab/CODEOWNERS`, and `docs/CODEOWNERS` in order (rejecting symlinks escaping the repository root).
     - Parses non-comment rules while supporting GitLab `[Section]` / `^[Section][N] @owners` default owners and last-match-wins semantics (including ownerless unassign lines).
     - Evaluates five governance categories: `.delivery/`, CI configuration (`.github/workflows/`, `.gitlab-ci.yml`), host hook/settings folders (`.claude/`, `.cursor/`, `.codex/`, `adapters/`), `REVIEW.md`, and check scripts (`scripts/`, `factory/scripts/`), distinguishing explicit path rules from wildcard `*` fallback coverage.
   - **Opt-in CODEOWNERS scaffolding (`scaffoldCodeowners`):**
     - Selects `.github/CODEOWNERS` for GitHub, `.gitlab/CODEOWNERS` for GitLab, and root `CODEOWNERS` for unknown/custom forges.
     - Requires `confirmed: true`, validates owner handles, refuses overwriting an existing `CODEOWNERS` unless `force: true`, rejects path traversal and symlinks along any ancestor or target path, and never calls any remote forge API.
   - **Doctor checks (`governanceDoctorChecks`):**
     - Emits two advisory checks (`required: false`): `CODEOWNERS coverage` and `Default-branch protection`.
     - When no executable forge adapter exists on disk or credentials are absent, skips spawning and returns a fast advisory `Needs setup` result; when invoking an executable adapter, bounds execution with a short timeout and catches errors gracefully.

3. **Doctor, Init, and Setup integration:**
   - `doctor.ts`: invokes `governanceDoctorChecks` inside `runDoctor` (supporting optional `branchProtection` / `queryBranchProtection` injection for deterministic tests) without altering `doctorReadiness` or exit codes.
   - `delivery-init.ts`: audits `CODEOWNERS` during init, reports status and recommended scaffold path in `formatInitHandoff`, and supports opt-in `--scaffold-codeowners [<@owner,...>]` / `--codeowners-owner <@owner>` / `--confirm-codeowners` / `--force-codeowners` after confirmation.
   - `skills/delivery/workflows/setup.md`: adds crisp generic-boundary-clean instructions for auditing and optionally scaffolding `CODEOWNERS` within the existing size ceiling.

## Test Seams

1. **Forge adapter & contract seam (`forge-provider.test.ts`, `github-forge.test.ts`, `gitlab-forge.test.ts`, `mcp-normalize.test.ts`):**
   - *Catches:* Schema validation, GitHub classic protection + rulesets + unprotected + 403/404 scope fallback, GitLab protected branch + Maintainer push + unprotected + 403/404 scope fallback, strictly `GET`-only requests, and MCP normalization parity.
   - *Misses:* Live remote API behavior changes on hosted GitHub Enterprise or self-hosted GitLab instances.
2. **Governance audit & scaffold seam (`governance-check.test.ts`):**
   - *Catches:* Discovery across root/`.github/`/`.gitlab/`/`docs/`, comment/section/last-match parsing, wildcard `*` vs explicit path rules, missing category detection, forge-appropriate scaffold paths, confirmation requirement, overwrite refusal without `--force`, and path-traversal/symlink rejection.
   - *Misses:* Proprietary enterprise CODEOWNERS syntax extensions beyond standard GitHub/GitLab rules.
3. **Doctor, init, and workflow contract seam (`doctor.test.ts`, `delivery-init.test.ts`, `governance-specs.test.ts`):**
   - *Catches:* Advisory `Needs setup` vs `Ready now` reporting without flipping doctor exit codes, fast no-network behavior without credentials, opt-in init scaffolding with explicit confirmation, and generic-boundary / skill-size compliance.

## Rejected Alternatives

- **Mutating remote branch protection via forge API during `/delivery init`:** Rejected because remote governance configuration is strictly human-owned and out of scope.
- **Making missing `CODEOWNERS` or unreadable branch protection a required doctor check:** Rejected because Option B mandates advisory `Needs setup` posture so existing setups and restricted tokens stay unblocked.
