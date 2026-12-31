# Rule-to-enforcement mapping

Read this when `/delivery retro` Step 7 records the fix level for a recurring finding, or when a repository maintains its `/design-principles` rule table.

## Why

A rule that lives only in prose is easy to ignore, and the same finding returns. A rule becomes reliable when something that cannot be skipped enforces it. Record, for every recurring rule, which mechanism enforces it.

## The five mechanisms

| Mechanism | Enforced by | Typical owner or check command |
|-----------|-------------|--------------------------------|
| `type` | A schema or type that cannot express the mistake. | The typecheck command. |
| `test` | A test that fails on the mistake. | The test file and test command. |
| `lint` | A lint rule, hook, or static check whose message names the fix. | The lint command. |
| `gate` | A CI or pipeline gate that blocks the merge or stage. | The gate name and its command. |
| `prose` | A written rule that a reader must remember. | A named person or role. |

Prefer `type`, `test`, `lint`, or `gate` over `prose` whenever one is feasible. Use `prose` only for a judgement call no deterministic check could make, and say what would let it graduate.

## Table format

Use one row per rule, with exactly these columns:

```markdown
| Rule | Mechanism | Owner / Check Command | Promotion Criteria |
|------|-----------|-----------------------|--------------------|
| No silent fallbacks | lint | lint rule name and lint command | n/a |
| Ledger writes use compare-and-swap | test | test file and test command | n/a |
| Naming and tone conventions | prose | owner name | promote to lint after 2 recurrences |
```

Row rules:

- The mechanism is exactly one of `type`, `test`, `lint`, `gate`, `prose`. An empty or unknown mechanism is invalid.
- A `type`, `test`, `lint`, or `gate` row names the owner or check command that proves it, and writes `n/a` for promotion.
- A `prose` row names promotion criteria: the recurrence count or event that promotes it to a deterministic mechanism.
- Each rule appears once.

## In a retro entry

For each qualifying mistake class, add the mapping next to the fix level, for example:

`Class: draft omits migration down path | fix level: deterministic check | mapping: lint | check: migration lint command | promotion: n/a`

When the class can only be recorded as `prose` today, give the promotion criteria and the evidence that would justify the upgrade. A later retro that finds the same class still on `prose` after the criteria are met proposes promoting it.

## Validating a table

A repository's `/design-principles` skill keeps this table under a `## Rule-to-enforcement map` heading. Validate it with:

`bun "${FACTORY_ROOT}/scripts/project-skills.ts" check-enforcement .agents/skills/design-principles/SKILL.md`

Exit 0 means every row has a known mechanism and the cells its mechanism requires. Existing calibrated skills without the table stay valid for project-skill discovery. Retro proposes adding the table; it never overwrites a calibrated skill without operator confirmation.
