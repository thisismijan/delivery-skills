## ADDED Requirements

### Requirement: Stage skills use the short provider command form and help output within lowered ceilings

Stage skills (`skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/execute/reference/re-entry.md`, `skills/address-comments/SKILL.md`, `skills/code-review-max/SKILL.md`, and `skills/mr-review/SKILL.md`) and delivery workflows (`skills/delivery/SKILL.md` and `skills/delivery/workflows/{auto,epic-to-backlog,mr-review-to-ready,pipeline-monitoring,post-merge-verify,release-readiness,walkthrough}.md`) SHALL invoke `forge-provider.ts` and `work-item-provider.ts` in the short form without repeating `<repoRoot>` and `"${FACTORY_ROOT}/runtime-manifest.json"`, and SHALL point to `--help` for input payload shapes instead of repeating inline JSON payload objects while preserving all behavioral rules. `forge-provider.ts --help`, `work-item-provider.ts --help`, `factory/RUNTIME.md`, `factory/WORK-ITEMS.md`, and `docs/reference.md` SHALL document both the short form and optional explicit positional arguments. For every modified `SKILL.md` file tracked by `factory/scripts/skill-size.ts` (`skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, `skills/code-review-max/SKILL.md`, `skills/mr-review/SKILL.md`, and `skills/delivery/SKILL.md`), `factory/skill-size-ceilings.json` SHALL record its exact post-edit byte size, strictly below its prior ceiling.

#### Scenario: Provider help and docs describe short and explicit forms

- **WHEN** `forge-provider.ts --help` and `work-item-provider.ts --help` run and the pack contract suite inspects `factory/RUNTIME.md`, `factory/WORK-ITEMS.md`, and `docs/reference.md`
- **THEN** both `--help` outputs and operator docs show optional `[<repository-root> <runtime-manifest>]` arguments and explain default resolution

#### Scenario: Stage skills and workflows use the short form within lowered ceilings

- **WHEN** the pack contract test suite and `skill-size.ts check` run
- **THEN** stage skills and delivery workflows invoke `forge-provider.ts` and `work-item-provider.ts` in the short form without repeating `<repoRoot>` and `"${FACTORY_ROOT}/runtime-manifest.json"` or inline JSON payload objects
- **AND** all behavioral workflow contracts pass and `skill-size.ts check` exits 0 against the lowered byte ceilings in `factory/skill-size-ceilings.json`
