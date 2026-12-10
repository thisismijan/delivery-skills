## Why

Slices `LOCAL-1` through `LOCAL-7` slimmed the delivery skills pack across skills, workflows, subagent prompts, micro-references, and frontmatter descriptions, but `factory/scripts/skill-size.ts` and `factory/skill-size-ceilings.json` still enforce byte ceilings only on `skills/*/SKILL.md`. Without ceilings on delivery workflows (`skills/delivery/workflows/*.md`), subagent prompts (`factory/agents/*.md`), summed cold-start load paths (`single-step`, `auto`, `draft`, `execute`, `review`), and the total frontmatter description budget (`frontmatter:descriptions`), future edits can silently regrow token usage. At the same time, `factory/scripts/workflow-contracts.test.ts` and `skills/delivery/checks/delivery-specs.test.ts` duplicate multi-file prose regex checks and hand-rolled constant scrapers across both suites, hiding which test owns each behavioral invariant.

## What Changes

- Extend `factory/scripts/skill-size.ts` and `factory/skill-size-ceilings.json` to track and enforce recorded ceilings for:
  - all 8 `skills/*/SKILL.md` files (kept locked at their exact post-optimization byte sizes with no existing ceiling raised),
  - all 14 delivery workflows under `skills/delivery/workflows/*.md`,
  - all 14 subagent prompts under `factory/agents/*.md`,
  - 5 summed cold-start load budgets (`cold-start:single-step`, `cold-start:auto`, `cold-start:draft`, `cold-start:execute`, `cold-start:review`), and
  - the aggregate frontmatter description budget (`frontmatter:descriptions`, UTF-8 byte sum of all `skills/*/SKILL.md` frontmatter `description` values).
- Support both checkout layout (`skills/` + `factory/`) and installed layout (`<skills-dir>/*` + `<skills-dir>/_factory/`) in `factory/scripts/skill-size.ts`, fail closed when any tracked target exceeds its ceiling, lacks a ceiling, has a stale ceiling, or misses a cold-start constituent file, and extend `skill-size.ts raise <target>` to update any tracked file or budget ceiling deliberately.
- Consolidate duplicated multi-file prose regex assertions and ad-hoc script constant scrapers across `factory/scripts/workflow-contracts.test.ts` and `skills/delivery/checks/delivery-specs.test.ts`:
  - Import the zero-dependency `skill-size.ts` module directly from `FACTORY_SCRIPTS` in `delivery-specs.test.ts` and unify all `zod`-dependent script constant reads behind shared `readExportedString`/`readExportedNumber` helpers plus canonical `FORGE_PROVIDER_INVOCATION` / `PROVIDER_NATIVE_FORGE_REGEX_SOURCE` / `PROVIDER_NATIVE_FORGE_PATTERN` exports in `forge-provider.ts`.
  - Establish one canonical test owner per invariant: keep live skill/workflow prose contracts (`normalized forge commands`, `code-review-max` coverage check, `address-comments` draft invariant, `human decision context`, parallel worker fan-out/ledger rules, continuous-delivery boundaries, `code-review-max` lens-tier rules, and `delivery` budget-gate rules) once in `skills/delivery/checks/delivery-specs.test.ts` (running in both checkout and fresh install), and keep checkout-only doc/runtime/subagent/provider checks in `factory/scripts/workflow-contracts.test.ts` without dropping or weakening any assertion.
- Verify `skill-size.ts check` and the full delivery contract suite from both the repository checkout and a fresh `install.sh` installation (updating `factory/scripts/installed-contract-suite.test.ts` and `factory/scripts/skill-size.test.ts`).
- Update operator and maintainer documentation (`docs/reference.md`, `factory/CONVENTIONS.md`, `CONTRIBUTING.md`, `docs/troubleshooting.md`, and `factory/scripts/docs-commands.test.ts`) to describe the extended ceiling scope and `skill-size.ts raise <target>` invocation.

## Capabilities

### New Capabilities

### Modified Capabilities
- `generic-skill-packaging`: Extend size ceiling enforcement to skills, delivery workflows, subagent prompts, summed cold-start load budgets, and aggregate frontmatter descriptions across checkout and fresh install, and keep duplicated skill-prose contract assertions consolidated on single canonical sources and deterministic script exports.

## Impact

- Size enforcement and ceilings: `factory/scripts/skill-size.ts`, `factory/scripts/skill-size.test.ts`, `factory/skill-size-ceilings.json`.
- Canonical provider constants and contract suites: `factory/scripts/forge-provider.ts`, `factory/scripts/workflow-contracts.test.ts`, `skills/delivery/checks/delivery-specs.test.ts`, `factory/scripts/installed-contract-suite.test.ts`, `factory/scripts/docs-commands.test.ts`.
- Documentation: `docs/reference.md`, `factory/CONVENTIONS.md`, `CONTRIBUTING.md`, `docs/troubleshooting.md`.
- Out of scope and untouched: runtime behavior of stage skills, workflows, or subagent prompts; raising any existing `SKILL.md` ceiling; weakening or removing any behavioral invariant.
