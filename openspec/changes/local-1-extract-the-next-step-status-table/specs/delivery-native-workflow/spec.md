## ADDED Requirements

### Requirement: Next-step status table lives in its own bundled reference

The delivery skill SHALL store the `### Next step by status` table in
`skills/delivery/reference/next-step-table.md` as the single source of truth
for mapping ledger status tags to next steps. Single-step Next-line lookups in
the conductor (`skills/delivery/SKILL.md`, under `## Source of truth` and
`### Every other entry`) and entry details (`skills/delivery/reference/entries.md`,
under `## Single steps`, `## Entry B — Resume`, and `## Entry S — Status`) SHALL
reference `reference/next-step-table.md` and SHALL NOT direct single-step runs
to read `workflows/auto.md`. `skills/delivery/workflows/auto.md` SHALL point to
`reference/next-step-table.md` under `## The loop` and `### Next step by status`
without duplicating status-table rows. `factory/scripts/next-action.ts` SHALL
read `reference/next-step-table.md` under the resolved delivery skill root so
every ledger status tag maps to its next step without reading
`workflows/auto.md`. `skills/delivery/SKILL.md` SHALL stay within its recorded
byte ceiling in `factory/skill-size-ceilings.json`.

#### Scenario: Single-step Next-line lookup reads the dedicated reference

- **GIVEN** the delivery conductor finishes a single-step command or status lookup and needs the `Next:` line for a ledger status
- **WHEN** `skills/delivery/SKILL.md` (`## Source of truth` and `### Every other entry`) and `skills/delivery/reference/entries.md` (`## Single steps`, `## Entry B — Resume`, and `## Entry S — Status`) are inspected
- **THEN** `### Every other entry` and those three sections of `skills/delivery/reference/entries.md` name `reference/next-step-table.md` and do not contain `workflows/auto.md`, and `## Source of truth` directs Next-line lookups to `reference/next-step-table.md` while keeping `workflows/auto.md` only for `auto`

#### Scenario: Next-action resolver matches every ledger status tag from the dedicated reference

- **GIVEN** `factory/scripts/next-action.ts` resolves the next legal verb for a ledger status under `DELIVERY_SKILL_ROOT`
- **WHEN** `selectNextAction` runs against a skill root whose `workflows/auto.md` has no status table and the pack contract suite runs
- **THEN** `selectNextAction` resolves the next legal step from `reference/next-step-table.md`, and every status tag defined in `skills/delivery/workflows/delivery-ledger.md` matches an entry in `skills/delivery/reference/next-step-table.md`

#### Scenario: Auto workflow points to the dedicated reference without duplicating rows

- **GIVEN** `skills/delivery/workflows/auto.md` runs its loop and looks up the next step for a key's ledger status
- **WHEN** `skills/delivery/workflows/auto.md` is inspected
- **THEN** `## The loop` and `### Next step by status` point to `reference/next-step-table.md` and `skills/delivery/workflows/auto.md` contains no status-table rows (`| \`[...]\``)
