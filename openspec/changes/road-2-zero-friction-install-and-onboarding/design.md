# Design: Zero-friction install, SemVer Bun compatibility, express init, and concise README

## Architecture

1. **SemVer Bun compatibility (`factory/scripts/bun-runtime.ts`, `install.sh`, `doctor.ts`):**
   - Add `isCompatibleBunVersion(minimum: string, found: string): boolean` checking `found >= minimum` and `major(found) === major(minimum)` using strict numeric SemVer parsing (refusing malformed strings).
   - `doctor.ts` marks `Bun runtime` as `Ready now` when `isCompatibleBunVersion(expected, found)` is true (noting exact match vs. compatible newer minor/patch) and `Needs setup` when missing, `< minimum`, or next major.
   - `.gitlab-ci.yml` and `factory/scripts/ci-pipeline.test.ts` continue pinning CI to the exact `packageManager` tag so CI remains deterministic.
2. **Neutral adapter wrapper defaults (`adapters/cursor/install.sh`, `adapters/cursor/install-plugin.sh`, `adapters/claude-code/install.sh`, `adapters/codex/install.sh`):**
   - Stop injecting `--provider gitlab` unconditionally. Forward user-supplied `--provider` flags directly to `install.sh`; when none are supplied, install the generic pack (`local-files` ready immediately) and print the one-line command to overlay `--provider github`, `--provider gitlab`, or `--provider jira`.
   - Preserve `adapters/sync-hosts.sh` behavior of retaining each existing target's recorded providers from `runtime-manifest.json` when `--provider` is omitted.
3. **Non-colliding credential resolution (`factory/scripts/provider-contract.ts`, `providers/github/`, `providers/gitlab/`):**
   - Remove the shared `~/token` fallback from both `githubCredentialPresent` and `gitlabCredentialPresent` (keeping `GITHUB_TOKEN`/`GH_TOKEN`/`GH_TOKEN_FILE` and `GITLAB_TOKEN`/`GL_TOKEN_FILE`, plus dedicated `~/github-token` and `~/gitlab-token`).
   - Add a warning in `doctor.ts` if a legacy `~/token` file exists, pointing to the exact migration path, without printing its value.
   - Detect authenticated `gh auth token` / `glab` CLI sessions as valid credential sources when the CLI binary is present and returns status 0 (never printing or logging token output).
4. **Express init (`factory/scripts/delivery-init.ts`, `skills/delivery/workflows/setup.md`):**
   - Add `--quick` flag to `delivery-init.ts` and `/delivery init --quick` in `setup.md`.
   - In `--quick` mode, inspect `git remote get-url origin` strictly to label a `(detected remote)` hint beside matching options in the prompt — never auto-selecting or bypassing explicit `--work-items <id>` confirmation.
   - Once confirmed, write `.gitignore` and `.delivery/work-items.json` and exit immediately without prompting for placement settings, board mapping, worktree files, or sandbox setup (printing the single command to configure those later if needed).
5. **Concise `README.md`:**
   - Move exhaustive tables and deep edge-case prose from `README.md` into `docs/workflow.md` and `docs/reference.md`, keeping `README.md` around 150–200 lines covering value proposition, benchmark table, install, quick start, core guarantees, and doc links.

## Dependencies & Ordering

- No upstream dependencies; runs cleanly in Phase A in parallel with `ROAD-1`, `ROAD-3`, and `ROAD-4`.
- `ROAD-5` builds on the cleaner install and `delivery-init.ts --quick` contract.

## Test Seams

1. **Bun SemVer seam (`isCompatibleBunVersion` and `bunRuntimeDetail` in `factory/scripts/bun-runtime.ts`):**
   - *Catches:* Exact match (`1.4.2`), compatible patch/minor (`1.4.5`, `1.9.0`), too-old (`1.4.1`), breaking major (`2.0.0`), and malformed version strings.
   - *Misses:* External `curl` installer availability.
2. **Credential & wrapper seam (`provider-contract.test.ts`, `doctor.test.ts`, `install-packaging.test.ts`):**
   - *Catches:* Removal of `~/token` collision, dedicated token file paths, neutral wrapper defaults without `--provider gitlab`, and `sync-hosts.sh` provider preservation.
   - *Misses:* Live remote API authentication against GitHub/GitLab servers.
3. **Express init seam (`delivery-init.test.ts`):**
   - *Catches:* `--quick` refusing unconfirmed runs, emitting non-authoritative remote hint, writing `.gitignore` + `.delivery/work-items.json`, and skipping optional prompts.
   - *Misses:* Interactive host conversational wording.

## Rejected Alternatives

- **Auto-selecting GitHub or GitLab from `git remote` without asking:** Rejected because it violates the explicit work-item provider consent invariant in `factory/WORK-ITEMS.md` and `openspec/specs/generic-work-items/spec.md`.
- **Allowing Bun `2.x` automatically:** Rejected because a major runtime bump can change `Bun.spawn` or `bun:test` semantics; failing closed at the next major boundary is safer.
