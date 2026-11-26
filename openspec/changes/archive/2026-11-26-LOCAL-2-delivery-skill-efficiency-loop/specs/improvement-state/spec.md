## ADDED Requirements

### Requirement: Papercuts may seed a candidate but never install it

Candidate preparation SHALL accept grouped papercut reports from the state root as evidence sources alongside accepted Lessons. A candidate seeded only from papercuts SHALL still receive paired evaluation and SHALL install only after the operator approves that exact candidate. Papercuts SHALL NOT change the live skill by themselves.

#### Scenario: Grouped papercuts prepare a candidate

- **WHEN** improve preparation finds papercuts for one scriptOrSkill meeting the grouping threshold or severity `bug`
- **THEN** it may create a candidate under the state-root candidates folder citing those papercut ids
- **AND** the live skill is unchanged

#### Scenario: Apply still requires operator approval

- **WHEN** a papercut-seeded candidate is evaluated and awaiting approval
- **THEN** apply installs it only after the operator approves that exact candidate id

### Requirement: Ablation candidates record what was removed

When a candidate includes an ablation arm, its manifest SHALL name the sections or files removed or shortened and SHALL point at the ablation tree used in paired evaluation. Status transitions stay append-only.

#### Scenario: Ablation manifest is explicit

- **WHEN** an ablation-capable candidate is prepared
- **THEN** its manifest lists the removed or shortened sections
- **AND** the ablation tree path is recorded before evaluation
