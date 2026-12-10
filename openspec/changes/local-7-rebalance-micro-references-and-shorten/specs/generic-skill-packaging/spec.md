## ADDED Requirements

### Requirement: Skill reference pointers resolve and stage-skill references avoid trivial sub-1-KB files
Every `reference/<name>.md` pointer inside any `skills/*/SKILL.md` file SHALL resolve to an existing file in that skill's `reference/` directory. Every file under a stage skill's `reference/` directory (`skills/draft/reference/`, `skills/execute/reference/`, `skills/address-comments/reference/`, `skills/code-review-max/reference/`, and `skills/groom/reference/`) SHALL be referenced by its parent `SKILL.md` and SHALL be at least 1,024 bytes so trivial single-rule notes live inline in their parent skill and related rare branches live together in cohesive per-skill reference files.

#### Scenario: Every skill reference pointer resolves cleanly
- **GIVEN** every `reference/<name>.md` pointer across all `skills/*/SKILL.md` files
- **WHEN** the pack contract suite checks pointer resolution
- **THEN** every pointer resolves to an existing file in that skill's `reference/` directory with zero broken pointers

#### Scenario: Stage-skill reference files meet the 1 KB floor and have no orphans
- **GIVEN** every file under `skills/draft/reference/`, `skills/execute/reference/`, `skills/address-comments/reference/`, `skills/code-review-max/reference/`, and `skills/groom/reference/`
- **WHEN** the pack contract suite inspects the stage-skill reference layout
- **THEN** every file is at least 1,024 bytes, every file is referenced by its parent `SKILL.md`, and every per-skill behavioral contract (including inlined single-rule notes and consolidated rare-branch sections) passes

#### Scenario: Lowered skill size ceilings enforce the post-rebalance sizes
- **GIVEN** the updated `skills/*/SKILL.md` files and `factory/skill-size-ceilings.json`
- **WHEN** the skill size check and pack test suite run
- **THEN** every `SKILL.md` fits within its lowered recorded ceiling in `factory/skill-size-ceilings.json`
