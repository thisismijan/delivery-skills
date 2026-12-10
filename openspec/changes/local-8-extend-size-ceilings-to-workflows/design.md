## Context

- `factory/scripts/skill-size.ts` currently enforces byte ceilings in `factory/skill-size-ceilings.json` only for `skills/*/SKILL.md` files (8 files, locked at exact post-optimization byte sizes from `LOCAL-1`..`LOCAL-7`).
- Delivery workflows (`skills/delivery/workflows/*.md`, 14 files), subagent prompts (`factory/agents/*.md`, 14 files), summed cold-start load budgets (`single-step`, `auto`, `draft`, `execute`, `review`), and the aggregate frontmatter description budget (`frontmatter:descriptions`, currently 1,402 bytes across all 8 skills) are not guarded by `skill-size.ts`.
- `skills/delivery/checks/delivery-specs.test.ts` (3,008 lines) and `factory/scripts/workflow-contracts.test.ts` (3,734 lines) duplicate multi-file prose regex assertions across eight feature areas and repeat ad-hoc source-file regex scrapers for script constants instead of binding to canonical script exports.

## Goals / Non-Goals

**Goals:**
- Extend `factory/scripts/skill-size.ts` and `factory/skill-size-ceilings.json` to enforce exact post-optimization ceilings for all 42 tracked targets (recorded directly from the live post-optimization repository sizes, preserving all 8 existing `SKILL.md` ceilings unchanged):
  1. All 8 `skills/*/SKILL.md` files (existing values unchanged): `address-comments` (18518), `code-review-max` (18592), `delivery` (20271), `draft` (18645), `execute` (18105), `groom` (19435), `mr-review` (11479), `openspec-archive` (4755).
  2. All 14 `skills/delivery/workflows/*.md` files (exact current byte sizes): `auto.md` (17129), `delivery-ledger.md` (12942), `discovery.md` (8556), `epic-to-backlog.md` (10061), `improve.md` (21624), `intake.md` (5296), `mr-review-to-ready.md` (7773), `pipeline-monitoring.md` (10107), `post-merge-verify.md` (7504), `release-readiness.md` (21684), `retro.md` (18576), `setup.md` (4674), `ticket-to-mr.md` (6151), `walkthrough.md` (4450).
  3. All 14 `factory/agents/*.md` files (exact current byte sizes): `approach-challenger.md` (3458), `comment-assessor.md` (4929), `conflict-resolver.md` (2384), `explain-back-reader.md` (3274), `feasibility-analyst.md` (6138), `first-pass-reviewer.md` (6027), `groom-explorer.md` (3051), `groom-writer.md` (6809), `holdout-reviewer.md` (8558), `implementer-opus.md` (5822), `implementer.md` (5735), `task-profile-controller.md` (4259), `test-writer.md` (7797), `ticket-assessor.md` (6819).
  4. Five named cold-start load budgets defined in `COLD_START_PATHS` using canonical repository-relative keys (mapped via `resolveLayout` to `<skillsDir>/...` for `skills/*` and `<factoryDir>/...` for `factory/*`, so every path resolves identically in checkout and fresh install):
     - `cold-start:single-step` (52087 bytes): `["skills/delivery/SDLC-CONSTITUTION.md", "factory/RUNTIME.md", "skills/delivery/SKILL.md", "skills/delivery/workflows/delivery-ledger.md", "skills/delivery/reference/next-step-table.md"]`
     - `cold-start:auto` (69216 bytes): `["skills/delivery/SDLC-CONSTITUTION.md", "factory/RUNTIME.md", "skills/delivery/SKILL.md", "skills/delivery/workflows/delivery-ledger.md", "skills/delivery/reference/next-step-table.md", "skills/delivery/workflows/auto.md"]`
     - `cold-start:draft` (34304 bytes): `["skills/delivery/SDLC-CONSTITUTION.md", "factory/RUNTIME.md", "skills/draft/SKILL.md"]`
     - `cold-start:execute` (33764 bytes): `["skills/delivery/SDLC-CONSTITUTION.md", "factory/RUNTIME.md", "skills/execute/SKILL.md"]`
     - `cold-start:review` (53503 bytes): `["skills/delivery/SDLC-CONSTITUTION.md", "factory/RUNTIME.md", "skills/delivery/workflows/mr-review-to-ready.md", "skills/code-review-max/SKILL.md", "skills/mr-review/SKILL.md"]`
  5. `frontmatter:descriptions` (1402 bytes): sum of `Buffer.byteLength(parseSkillDescription(readFileSync(file, "utf8")) ?? "", "utf8")` across all `skills/*/SKILL.md` files, reusing `parseSkillDescription` from `factory/scripts/skill-metadata.ts` (zero-dependency module).
- Keep `factory/skill-size-ceilings.json` as a flat alphabetically sorted `Record<string, number>` so `readCeilings()` stays backwards-compatible and `skill-size.ts raise <target>` updates any tracked file or budget key uniformly.
- Support both checkout layout (`skills/` + `factory/`) and fresh-install layout (`<skills-dir>/*` + `<skills-dir>/_factory/`) in `skill-size.ts` so `skill-size.ts check` runs identically in checkout and fresh install.
- Consolidate the 8 duplicated multi-file prose contract groups onto single canonical owners and deterministic script exports with zero lost behavioral coverage.
- Update `docs/reference.md`, `factory/CONVENTIONS.md`, `CONTRIBUTING.md`, `docs/troubleshooting.md`, and `factory/scripts/docs-commands.test.ts`.

**Non-Goals:**
- Changing runtime behavior of any stage skill, workflow, or subagent prompt.
- Raising any existing `SKILL.md` byte ceiling.
- Weakening or removing any behavioral contract assertion or gate.
- Adding new external dependencies (keeping `skill-size.ts` zero-dependency so it runs in `DELIVERY_INSTALL_SKIP_BUN=1` installed contract tests as well as full production installs).

## Decisions

1. **Flat ceiling map schema in `factory/skill-size-ceilings.json`:**
   - Store all 42 entries in one flat sorted `Record<string, number>` (`skills/...`, `factory/agents/...`, `cold-start:<invocation>`, `frontmatter:descriptions`).
   - Rationale: preserves backwards compatibility with `readCeilings(): SkillSizes`, allows one uniform CLI (`skill-size.ts raise <target>`) for files and budgets, and keeps diffs reviewable line-by-line.
   - Rejected alternative: splitting into two JSON files or a nested object schema (`{ files, coldStart, frontmatter }`), which would break existing `Record<string, number>` readers and complicate the `raise` CLI with extra subcommands or flags.

2. **Exports, layout resolution, fail-closed measurement, and testable CLI in `factory/scripts/skill-size.ts`:**
   - Note on `install.sh` layout: `copy_factory` (`install.sh` lines 199-215) copies every non-test file from `factory/` (including `skill-size-ceilings.json`, `agents/*.md`, `RUNTIME.md`, `scripts/skill-size.ts`, and `scripts/skill-metadata.ts`) into `<skills-dir>/_factory/`, while copying each `skills/<name>/` directory into `<skills-dir>/<name>/`. Therefore `PACK_ROOT = join(import.meta.dir, "..", "..")` resolves to the repository root in a checkout and to `<skills-dir>` in an install, and `SKILL_SIZE_CEILINGS_PATH = join(import.meta.dir, "..", "skill-size-ceilings.json")` resolves to `<repo>/factory/skill-size-ceilings.json` in a checkout and `<skills-dir>/_factory/skill-size-ceilings.json` in an install.
   - Export:
     - `PACK_ROOT: string` (`join(import.meta.dir, "..", "..")`)
     - `SKILL_SIZE_CEILINGS_PATH: string` (`join(import.meta.dir, "..", "skill-size-ceilings.json")`)
     - `SKILL_SIZE_CHECK_INVOCATION = "scripts/skill-size.ts check"`
     - `SKILL_SIZE_RAISE_INVOCATION = "scripts/skill-size.ts raise <target>"`
     - `FRONTMATTER_DESCRIPTIONS_KEY = "frontmatter:descriptions"`
     - `COLD_START_PATHS: Readonly<Record<string, readonly string[]>>`
     - `type PackLayout = { skillsDir: string; factoryDir: string; ceilingsPath: string }`
     - `resolveLayout(packRoot?: string): PackLayout` — checks checkout layout (`existsSync(join(root, "skills")) && existsSync(join(root, "factory"))` -> `skillsDir = join(root, "skills")`, `factoryDir = join(root, "factory")`, `ceilingsPath = join(root, "factory", "skill-size-ceilings.json")`) first, then installed layout (`existsSync(join(root, "_factory"))` -> `skillsDir = root`, `factoryDir = join(root, "_factory")`, `ceilingsPath = join(root, "_factory", "skill-size-ceilings.json")`), and defaults to checkout layout.
     - `skillFiles(root?: string): string[]` — skips `_factory` and dot-prefixed directories so installed layouts discover only real skill `SKILL.md` files.
     - `workflowFiles(root?: string): string[]` — lists sorted `*.md` files under `<skillsDir>/delivery/workflows`.
     - `agentFiles(root?: string): string[]` — lists sorted `*.md` files under `<factoryDir>/agents`.
     - `frontmatterDescriptionBytes(packRoot?: string): number` — sums UTF-8 byte lengths of `parseSkillDescription(...) ?? ""` across `skillFiles(layout.skillsDir)`.
     - `currentColdStartSizes(packRoot?: string): SkillSizes` — resolves each canonical path in `COLD_START_PATHS` via `resolveLayout` (`skills/<rest>` -> `join(layout.skillsDir, rest)`, `factory/<rest>` -> `join(layout.factoryDir, rest)`). If any constituent file does not exist, throws an Error naming both the cold-start budget key and the missing path so `check` fails closed with non-zero exit.
     - `currentSizes(packRoot?: string): SkillSizes` — returns all 42 entries keyed canonically (`skills/...`, `factory/agents/...`, `cold-start:*`, `frontmatter:descriptions`), sorted by key.
     - `skillSizeIssues(ceilings: SkillSizes, sizes: SkillSizes): string[]` — reports missing ceiling (`${key} has no recorded size ceiling. Record one with ${SKILL_SIZE_RAISE_INVOCATION}.`), exceeded ceiling (`${key} is ${size} bytes, over its ceiling of ${ceiling}. Slim it, or raise the ceiling deliberately with ${SKILL_SIZE_RAISE_INVOCATION}.`), and stale ceiling (`${key} has a ceiling but no such tracked target exists.`). Update the existing stale-ceiling assertion in `factory/scripts/skill-size.test.ts` to expect `"no such tracked target exists."`.
     - `runSkillSizeCli(args: string[], options?: { packRoot?: string; ceilingsPath?: string }): { exitCode: number; stdout: string; stderr: string }` — pure entry point invoked by `if (import.meta.main)` with defaults `packRoot = PACK_ROOT`, `ceilingsPath = resolveLayout(packRoot).ceilingsPath`:
       - `["check"]`: computes `skillSizeIssues(readCeilings(ceilingsPath), currentSizes(packRoot))`; returns `{ exitCode: 0, stdout: "", stderr: "" }` when empty, `{ exitCode: 1, stdout: "", stderr: issues.join("\n") + "\n" }` when non-empty, and catches thrown errors (e.g. missing cold-start constituent or unreadable ceilings) returning `{ exitCode: 1, stdout: "", stderr: `${error.message}\n` }`.
       - `["raise", target]` (non-empty `target`): computes `sizes = currentSizes(packRoot)`; if `!(target in sizes)`, returns `{ exitCode: 1, stdout: "", stderr: `${target} is not a tracked file or budget in this pack.\n` }`; otherwise updates `ceilings[target] = sizes[target]`, writes sorted JSON (`\t` indent + trailing `\n`) to `ceilingsPath`, and returns `{ exitCode: 0, stdout: `${JSON.stringify({ [target]: sizes[target] })}\n`, stderr: "" }`.
       - Any other arguments: returns `{ exitCode: 2, stdout: "", stderr: `usage: ${SKILL_SIZE_CHECK_INVOCATION}\n       ${SKILL_SIZE_RAISE_INVOCATION}\n` }`.
       - In addition, `factory/scripts/installed-contract-suite.test.ts` spawns `bun <installedSkillsDir>/_factory/scripts/skill-size.ts check` directly as a subprocess.

3. **Docs and command-contract updates for `<target>`:**
   - `SKILL_SIZE_RAISE_INVOCATION` becomes `"scripts/skill-size.ts raise <target>"`.
   - `docs/reference.md` (`## Skill size ceilings`) shows `bun "$FACTORY_ROOT/scripts/skill-size.ts" check` and `bun "$FACTORY_ROOT/scripts/skill-size.ts" raise <target>`, documenting skills, workflows, subagent prompts, the 5 cold-start budgets, and `frontmatter:descriptions`.
   - `factory/CONVENTIONS.md` (`## Hardening (N6)`) documents `factory/skill-size-ceilings.json` and `skill-size.ts raise <target>` covering skills, workflows, agents, cold-start budgets, and frontmatter descriptions.
   - `CONTRIBUTING.md` (`## Skill size`) keeps `bun scripts/skill-size.ts raise skills/<name>/SKILL.md` as the concrete skill example and also documents `skill-size.ts raise <target>` for workflows, subagent prompts, cold-start budgets, and `frontmatter:descriptions`.
   - `docs/troubleshooting.md` updates its ceiling-exceeded fix entry to mention files and budgets with `skill-size.ts raise <target>`.
   - `factory/scripts/docs-commands.test.ts` updates its `.replace("<skill-path>", "skills/<name>/SKILL.md")` call to `.replace("<target>", "skills/<name>/SKILL.md")` so `docs/reference.md` is verified against `SKILL_SIZE_RAISE_INVOCATION` and `CONTRIBUTING.md` is verified against the concrete skill-path example.

4. **Canonical contract test consolidation (zero lost coverage):**
   - Add three new exports to `factory/scripts/forge-provider.ts` (replacing the duplicate local definitions in `workflow-contracts.test.ts` and `delivery-specs.test.ts`):
     - `export const FORGE_PROVIDER_INVOCATION = 'bun "${FACTORY_ROOT}/scripts/forge-provider.ts"';`
     - `export const PROVIDER_NATIVE_FORGE_REGEX_SOURCE = "\\b(?:gl-mr|gl-note|glab)\\b";`
     - `export const PROVIDER_NATIVE_FORGE_PATTERN = new RegExp(PROVIDER_NATIVE_FORGE_REGEX_SOURCE);`
   - In `skills/delivery/checks/delivery-specs.test.ts`:
     - Directly `await import(...)` the zero-dependency `skill-size.ts` module from `FACTORY_SCRIPTS` instead of raw-parsing `skill-size-ceilings.json`.
     - Replace all ad-hoc regex scrapers for scripts with transitive `zod` dependencies (`ledger-store.ts`, `stage3-readiness.ts`, `needs-validation.ts`, `cost-review.ts`, `config.ts`, `next-action.ts`, `look-away-metrics.ts`, `run-spend.ts`, `forge-provider.ts`) with two shared helpers: `readExportedString(file: string, name: string): string` (parsing a single- or double-quoted string literal exported as `export const <name> = ...`, using `JSON.parse` for double-quoted literals so escaped backslashes decode cleanly) and `readExportedNumber(file: string, name: string): number` (parsing numeric `export const <name> = ...`), constructing `PROVIDER_NATIVE = new RegExp(readExportedString("forge-provider.ts", "PROVIDER_NATIVE_FORGE_REGEX_SOURCE"))`. This keeps `installed-contract-suite.test.ts` (running with `DELIVERY_INSTALL_SKIP_BUN=1`) working offline without `node_modules`.
     - Consolidate the 8 duplicated skill-level contract groups so `delivery-specs.test.ts` is the single canonical owner of live `skills/**` prose invariants while `workflow-contracts.test.ts` owns checkout-only docs, runtime, subagent prompts, adapters, and providers:
       1. **Normalized forge commands**: Move the unique skill assertions from `workflow-contracts.test.ts` (`execute`: `"${FACTORY_ROOT}/runtime-manifest.json"` and `never merges, closes, or resolves threads`; `address-comments`: `One call per thread` and `never merge, close, or resolve threads`; `code-review-max`: `commits` order after `diff`, `Never review a partial diff`, `Treat reviewer consensus as proof.`, `Do not publish findings through the forge provider.`; `mr-review`: `Do not run forge-provider.ts diff during this phase`, `diff`, `anchors`, `must not set "approved": true`, `"approved": true`, `summary.md first`, per-note prompt/failure stop, `Never merge, close, or resolve threads`; `mr-review-to-ready`: `read`; `release-readiness`: `read`; `execute edge cases` in `PROVIDER_NATIVE` scan) into `delivery-specs.test.ts` `describe("normalized forge commands")`. Remove those 5 duplicated skill tests from `workflow-contracts.test.ts`, keeping `RUNTIME.md`/`CONVENTIONS.md` provider-native check, `RUNTIME.md`/`CONVENTIONS.md` forge routing check, and the short-form/no-inline-schema check in `workflow-contracts.test.ts`.
       2. **`code-review-max` coverage check**: Already completely and more strictly covered by `delivery-specs.test.ts` `describe("coverage check")` (exact one-line `coverage` command, `paths` command, section ordering, `standard` exact model identifier, read-only focused pass, adjudication inclusion). Remove the 2 duplicate tests from `workflow-contracts.test.ts`, keeping `operator docs name the coverage check and say the examined lists are self-reported`.
       3. **`address-comments` draft invariant**: Identical test in both suites; keep in `delivery-specs.test.ts` (`stage 3 readiness`) and remove the duplicate from `workflow-contracts.test.ts`.
       4. **Human decision brief**: Move the 3 unique assertions (`delivery` contains `## Human decision brief` and `read and follow \`reference/decision-brief.md\``; `auto` contains `Contradictory or unattributable.*remains a stop`) into `delivery-specs.test.ts` `describe("human decision context")`. Remove the 2 duplicated `decisionBrief` tests from `workflow-contracts.test.ts`, keeping `stage skills invoke the brief only when multiple paths are viable` (`draft` + `mrReview`) in `workflow-contracts.test.ts`.
       5. **Parallel worker fan-out and ledger**: Move the 2 unique `LEDGER` assertions (`### Parallel worker journals` and `/worker must not search for or\s+mutate the run ledger/i`) into `delivery-specs.test.ts` (`ready waves dispatch concurrently in isolated worktrees`). Remove the duplicate `parallel workers use isolated worktrees and coordinator-owned state` from `workflow-contracts.test.ts`, keeping `every live workflow and operator doc states the configured worktree cap` in `workflow-contracts.test.ts`.
       6. **Continuous-delivery boundaries**: Move the 2 unique `auto` boundary assertions (`/not authorization to merge.*accept a release risk.*install an improvement candidate/i` and `/never supplies improvement approval/i`) into `delivery-specs.test.ts` (`one plan approval authorizes routine stages but not human-owned decisions`). Remove the duplicate `continuous authorization preserves merge, risk, and install boundaries` from `workflow-contracts.test.ts` (`delivery` merge/close rules are already in `hard rules survive`).
       7. **`code-review-max` lens-tier / small-reversible rules**: Remove the 9 duplicated `codeReviewMax` regex lines at the start of `review cost controls preserve the high-risk and changed-code paths` in `workflow-contracts.test.ts` (already asserted in `delivery-specs.test.ts` `max review contract`), keeping all unique `measure`, `adjudication`, `contained change`, `review-packet.ts`, subagent prompt, and `address-comments` assertions.
       8. **Run-spend budget gate**: Move the unique `skills/delivery/` budget-gate assertions (`auto-fan-out.md` preflight-batch/record/hard ceiling/`[paused: budget]`, `next-step-table.md` `raise-ceiling`, `delivery-ledger.md` `[paused: budget]` + `Not a terminal stop`, `levels.md` `budgetMode`/`DEFAULT_BUDGET_MODE`/`DEFAULT_BUDGET_SOFT_FRACTION`, `decision-brief.md` `Choose phase`, `budget-gate.md` `decision brief`, `async-answers.md`, `routingProfiling`, `pause|pauses`, `not kill the run for budget`, and canonical `RUN_SPEND_*_INVOCATION` constants) into `delivery-specs.test.ts`. Remove the duplicate `the conductor names the budget checkpoint and pause path` from `workflow-contracts.test.ts`, keeping `operator docs name the budget knobs, scripts, and usage capability` in `workflow-contracts.test.ts`.

## Test Seams & Coverage Limits

1. **Size-ceiling unit and CLI seam (`factory/scripts/skill-size.test.ts`):**
   - Existing highest public seam for `skill-size.ts`.
   - Proves: all 42 live targets match `factory/skill-size-ceilings.json`, no existing `SKILL.md` ceiling was raised, `skillSizeIssues` catches oversized files/budgets, missing ceilings, and stale ceilings naming each target, missing cold-start constituent fails closed, and `runSkillSizeCli` `check`/`raise` on an isolated temporary pack root fails non-zero when a workflow, agent, cold-start budget, or `frontmatter:descriptions` exceeds its ceiling and passes after `raise <target>`.
   - *Catches:* regressions in discovery, budget summation, error reporting, CLI exit codes, and `raise` persistence. *Misses:* installer layout parity (covered by seam 2).

2. **Fresh-install packaging & contract seam (`factory/scripts/installed-contract-suite.test.ts` and `skills/delivery/checks/delivery-specs.test.ts`):**
   - Existing highest public seam for installed pack parity.
   - Runs `install.sh --skills-dir <tmp>` and executes both `bun test delivery/checks` and `bun <skills>/_factory/scripts/skill-size.ts check` against the fresh install.
   - *Catches:* missing files in `install.sh`, layout mismatches between checkout and `_factory/`, and broken imports under `DELIVERY_INSTALL_SKIP_BUN=1`. *Misses:* checkout-only docs/adapters (covered by seam 3).

3. **Checkout contract and docs seam (`factory/scripts/workflow-contracts.test.ts`, `factory/scripts/docs-commands.test.ts`, and `bun run check`):**
   - Existing seam for checkout docs, conventions, adapters, subagent prompts, TypeScript strictness, and Biome formatting/lint.
   - *Catches:* stale doc invocations, broken subagent/provider contracts, and lint/type regressions. *Misses:* live forge API calls (not in scope).

## Implementation Plan

1. Update `factory/scripts/skill-size.ts` to add `resolveLayout`, `workflowFiles`, `agentFiles`, `COLD_START_PATHS`, `FRONTMATTER_DESCRIPTIONS_KEY`, `frontmatterDescriptionBytes`, `currentColdStartSizes`, extended `currentSizes`, updated `skillSizeIssues`, `SKILL_SIZE_RAISE_INVOCATION`, and `runSkillSizeCli`.
2. Populate all 42 exact post-optimization ceilings in `factory/skill-size-ceilings.json` (preserving all 8 existing `SKILL.md` values unchanged).
3. Export `FORGE_PROVIDER_INVOCATION`, `PROVIDER_NATIVE_FORGE_REGEX_SOURCE`, and `PROVIDER_NATIVE_FORGE_PATTERN` from `factory/scripts/forge-provider.ts`.
4. Consolidate the 8 duplicated contract groups and constant readers across `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts`.
5. Expand `factory/scripts/skill-size.test.ts`, `factory/scripts/installed-contract-suite.test.ts`, and `factory/scripts/docs-commands.test.ts` to cover workflows, agents, cold-start budgets, `frontmatter:descriptions`, `raise`, and fresh-install `skill-size.ts check`.
6. Update `docs/reference.md`, `factory/CONVENTIONS.md`, `CONTRIBUTING.md`, and `docs/troubleshooting.md`.

## Risks / Trade-offs

- **Risk:** `delivery-specs.test.ts` runs under `DELIVERY_INSTALL_SKIP_BUN=1` in `installed-contract-suite.test.ts` (where `_factory/node_modules/` is omitted), so directly importing a `zod`-dependent script there would fail.
  - **Mitigation:** Directly import only the zero-dependency `skill-size.ts` module and read constants from scripts with transitive `zod` dependencies through one shared helper (`readExportedString` / `readExportedNumber`), verified by `installed-contract-suite.test.ts` and a full production `install.sh` run.
- **Risk:** Removing a duplicated test from `workflow-contracts.test.ts` could accidentally drop a unique assertion that `delivery-specs.test.ts` did not cover.
  - **Mitigation:** Move every unique skill-level assertion listed above into `delivery-specs.test.ts` before removing the duplicate from `workflow-contracts.test.ts`, and verify full clean-env CI passes.
