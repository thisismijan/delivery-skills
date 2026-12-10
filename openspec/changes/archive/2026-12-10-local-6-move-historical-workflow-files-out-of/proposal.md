## Why

The installed `skills/delivery/` tree still carries two retired history files (`NOTES.md` and `delivery-orchestrator.md`) alongside live-skill warnings telling readers to ignore them, leftover placeholder glitches from an earlier runtime rewrite, four verbatim copies of the papercut recovery block, and echoed trailing invariants sections at the end of stage `SKILL.md` files. All of that prose is installed and loaded into session context without changing behaviour.

## What Changes

- Move `skills/delivery/workflows/NOTES.md` and `skills/delivery/workflows/delivery-orchestrator.md` unchanged to checkout-only history documentation under `docs/history/NOTES.md` and `docs/history/delivery-orchestrator.md`.
- Update `skills/delivery/SKILL.md` (`## Source of truth`) to declare only live bundled sources and remove warnings to ignore the retired files; remove broken/historical links to `NOTES.md` and `delivery-orchestrator.md` from `epic-to-backlog.md`, `ticket-to-mr.md`, and `mr-review-to-ready.md`.
- Update the `delivery-workflow-authority` specification and contract tests in `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts` so installed skills contain neither retired file, live contracts never read historical files, and checkout-only tests verify the relocated history files under `docs/history/`.
- Fix leftover placeholder glitches and duplicated runtime command blocks in `skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, and `skills/delivery/workflows/mr-review-to-ready.md`.
- Extract the shared papercut recovery command and rules verbatim into `skills/delivery/reference/papercut.md`, and update `auto.md`, `ticket-to-mr.md`, `mr-review-to-ready.md`, and `pipeline-monitoring.md` to point to `../reference/papercut.md` instead of repeating the full command block.
- Remove the duplicated trailing invariants sections from `skills/execute/SKILL.md` (`12. **Invariants.**`), `skills/address-comments/SKILL.md` (`9. **Invariants.**`), and `skills/groom/SKILL.md` (`### Step 11 - Invariants this command holds`), while preserving all required workflow `## Never`, `## Terminal stops`, and `## Ledger writes` sections and `skills/code-review-max/SKILL.md`'s `## Never` section.

## Capabilities

### New Capabilities
- (none)

### Modified Capabilities
- `delivery-workflow-authority`: Historical workflow files (`NOTES.md`, `delivery-orchestrator.md`) live only in checkout history documentation (`docs/history/`), live skills do not warn readers to ignore them or link to them, live workflows carry no leftover placeholder glitches, and stage skills do not echo their top hard rules in trailing duplicated invariants sections while required workflow sections stay intact.
- `papercut-reporting`: The four recovery-gated workflows (`auto.md`, `ticket-to-mr.md`, `mr-review-to-ready.md`, `pipeline-monitoring.md`) share one bundled papercut reference (`skills/delivery/reference/papercut.md`) instead of duplicating the command block verbatim, with no change to any papercut rule.

## Impact

- Relocated files (content unchanged): `skills/delivery/workflows/NOTES.md` moved to `docs/history/NOTES.md` (new), `skills/delivery/workflows/delivery-orchestrator.md` moved to `docs/history/delivery-orchestrator.md` (new).
- Added bundled reference: `skills/delivery/reference/papercut.md` (new).
- Modified live skills/workflows: `skills/delivery/SKILL.md`, `skills/delivery/workflows/auto.md`, `skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, `skills/delivery/workflows/mr-review-to-ready.md`, `skills/delivery/workflows/pipeline-monitoring.md`, `skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, `skills/groom/SKILL.md`.
- Modified contract suites: `skills/delivery/checks/delivery-specs.test.ts`, `factory/scripts/workflow-contracts.test.ts`.
- Out of scope: removing required `## Never`, `## Terminal stops`, or `## Ledger writes` sections from live delivery workflows; changing any rule inside the shared papercut block; changing any content of the two relocated history files.
