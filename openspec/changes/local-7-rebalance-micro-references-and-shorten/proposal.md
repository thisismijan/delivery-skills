## Why

The delivery skills pack carries 24 micro-reference files under 1 KB across its stage skills (`draft`, `execute`, `address-comments`, and `code-review-max`), forcing a separate file read for single-rule rare paths, and 3,060 characters of always-on YAML frontmatter `description` text across its eight `SKILL.md` files that load into every session where the pack is installed. Rebalancing those micro-references and tightening all eight skill descriptions cuts always-on metadata overhead by more than half and eliminates single-rule file reads without changing any gate, workflow contract, or skill name.

## What Changes

- Shorten the YAML frontmatter `description` of all eight skills (`address-comments`, `code-review-max`, `delivery`, `draft`, `execute`, `groom`, `mr-review`, and `openspec-archive`) from 3,060 total characters to under 1,600 characters (each under 280 characters), keeping every trigger (`Use when`), non-trigger (`Not for`), and portable-metadata contract intact.
- Inline the four trivial single-rule micro-references under 1 KB directly into their parent stage skill:
  - `skills/draft/reference/readiness-skip.md` into `skills/draft/SKILL.md` (step 7c)
  - `skills/execute/reference/red-zones.md` into `skills/execute/SKILL.md` (step 2a, covering steps 2a and 9)
  - `skills/address-comments/reference/also-at.md` into `skills/address-comments/SKILL.md` (step 6)
  - `skills/code-review-max/reference/risk-zones.md` into `skills/code-review-max/SKILL.md` (`## Parallel review`)
- Consolidate the remaining 20 stage-skill reference files under 1 KB into cohesive per-skill references above 1 KB, updating every pointer in each stage `SKILL.md` to name the target section and file:
  - `skills/draft/reference/`: group `seam-options.md`, `held-out-samples.md`, `design-record.md`, and `durable-scenarios.md` into `spec-authoring-cases.md`; fold `feasibility-analyst.md` into `scripted-verdicts.md`; fold `unnamed-load.md` into `bounced-tickets.md`.
  - `skills/execute/reference/`: group `characterization.md`, `model-selection.md`, `test-contradicts-spec.md`, `held-out-samples.md`, and `verdict-routes.md` into `execution-edge-cases.md`.
  - `skills/address-comments/reference/`: group `gate-evidence-reuse.md`, `scope-rules.md`, and `empty-scope.md` into `scoping-and-reentry.md`; group `suggestion-apply.md` and `mechanical-edit-unit.md` into `scripted-fixes.md`.
  - `skills/code-review-max/reference/`: group `second-family.md`, `no-lenses.md`, `coverage-repair.md`, and `variant-search.md` into `edge-cases.md`.
- Update per-skill reference contract tests (`factory/scripts/workflow-contracts.test.ts`, `skills/delivery/checks/delivery-specs.test.ts`, and targeted script contract tests) to follow the consolidated layout, and add steady-state checks for frontmatter description budget, pointer resolution, and the 1 KB stage-skill reference floor.
- Lower the recorded byte ceilings in `factory/skill-size-ceilings.json` to match the smaller `SKILL.md` files.

## Capabilities

### New Capabilities

### Modified Capabilities
- `stage-skill-triggers`: Bound total frontmatter description length across the eight pack skills while keeping all trigger and non-trigger clauses intact.
- `generic-skill-packaging`: Require every `reference/<name>.md` pointer in a skill entry file to resolve to an existing file, require stage-skill reference files to be at least 1,024 bytes and referenced by their parent `SKILL.md`, and keep lowered skill size ceilings enforced.

## Impact

- Skill entry files: all eight `skills/*/SKILL.md` files.
- Stage-skill references: `skills/draft/reference/`, `skills/execute/reference/`, `skills/address-comments/reference/`, and `skills/code-review-max/reference/` (42 files reduced to 23 cohesive files, with 0 files under 1 KB). Non-stage conductor references under `skills/delivery/reference/` (including `papercut.md`, `async-answers.md`, and `work-item-choice.md`) remain unchanged.
- Metadata and contract suites: `factory/scripts/skill-metadata.test.ts`, `factory/scripts/workflow-contracts.test.ts`, `skills/delivery/checks/delivery-specs.test.ts`, `factory/scripts/risk-zones.test.ts`, `factory/scripts/second-family.test.ts`, `factory/scripts/subagent-outputs.test.ts`, `factory/scripts/variant-search.test.ts`, `factory/scripts/explorer-context.test.ts`, `factory/scripts/first-pass-readiness.test.ts`, `factory/scripts/characterize.test.ts`, `factory/scripts/rejected-alternatives.test.ts`, and `factory/skill-size-ceilings.json`.
- Out of scope and untouched: gate behavior, moving large multi-step guides (>1 KB) into `SKILL.md`, changing skill count or names, and `skills/delivery/reference/`.
