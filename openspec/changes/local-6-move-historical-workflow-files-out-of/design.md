## Context

`skills/delivery/workflows/` currently contains two retired history files (`skills/delivery/workflows/NOTES.md` and `skills/delivery/workflows/delivery-orchestrator.md`) that `install.sh` copies into every installed skills directory. To stop agents from following them, `skills/delivery/SKILL.md` carries explicit warnings in `## Source of truth`, and three live workflows (`skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, and `skills/delivery/workflows/mr-review-to-ready.md`) still link to them.

Those same three live workflows also contain leftover sed-style placeholder glitches from an earlier runtime rewrite (`the runtime or the runtime`, `a draft-ready the tracker`, `groom-paths.ts*.md`, `groom-paths.tstracker-keys.md`, and duplicated `the runtime:` command blocks). In addition, four recovery-gated workflows (`skills/delivery/workflows/auto.md`, `skills/delivery/workflows/ticket-to-mr.md`, `skills/delivery/workflows/mr-review-to-ready.md`, and `skills/delivery/workflows/pipeline-monitoring.md`) duplicate the exact `## Papercut after one failed recovery` command block, and three stage skills (`skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, and `skills/groom/SKILL.md`) end with trailing invariants sections that repeat their top `## Hard rules for this stage` and step rules.

## Goals / Non-Goals

**Goals:**
- Relocate `skills/delivery/workflows/NOTES.md` and `skills/delivery/workflows/delivery-orchestrator.md` unchanged to `docs/history/NOTES.md` (new) and `docs/history/delivery-orchestrator.md` (new).
- Remove warnings to ignore retired history files from `skills/delivery/SKILL.md` and remove historical file links from live workflows.
- Repair all leftover placeholder glitches and duplicated runtime command blocks in `skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, and `skills/delivery/workflows/mr-review-to-ready.md`.
- Extract one bundled reference `skills/delivery/reference/papercut.md` (new) with the unchanged papercut rules and exact `papercut.ts file` invocation, and point all four recovery-gated workflows to it while keeping `auto.md`'s `### After friction` and `### Sampled failure retros` subsections intact.
- Remove echoed trailing invariants from `skills/execute/SKILL.md` (`12. **Invariants.**`), `skills/address-comments/SKILL.md` (`9. **Invariants.**`), and `skills/groom/SKILL.md` (`### Step 11 - Invariants this command holds`).
- Update contract tests in `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts` so both the checkout suite and the installed contract suite enforce the new steady state.

**Non-Goals:**
- Removing required `## Never`, `## Terminal stops`, or `## Ledger writes` sections from live delivery workflows, or removing `## Never` from `skills/code-review-max/SKILL.md`.
- Changing any rule, flag, or storage path inside the shared papercut recovery procedure.
- Editing the content of `NOTES.md` or `delivery-orchestrator.md`.
- Lowering `factory/skill-size-ceilings.json` (handled separately in `LOCAL-8`; `skill-size.ts` permits files below their recorded ceilings).

## Decisions

1. **Checkout-only history directory (`docs/history/`).** `install.sh` copies `skills/` and `factory/` (as `_factory/`), not `docs/`. Moving `NOTES.md` and `delivery-orchestrator.md` via `git mv` to `docs/history/NOTES.md` (new) and `docs/history/delivery-orchestrator.md` (new) removes them from every installed skills tree automatically with zero installer changes and preserves git history and exact file contents. Verified across `factory/scripts/` and `skills/delivery/checks/`: no markdown link checker scans `docs/history/`, and `docs/README.md` is not asserted to enumerate subdirectories, so keeping the historical files' original relative links unchanged breaks no docs test.

2. **Live-only `## Source of truth` in `skills/delivery/SKILL.md`.** Once neither retired file ships under `skills/`, warning readers to ignore them wastes tokens and names nonexistent files. `## Source of truth` keeps all live precedence rules (`skills/delivery/SDLC-CONSTITUTION.md`, `skills/delivery/sdlc-constitution.json`, conductor `skills/delivery/SKILL.md`, `skills/delivery/workflows/auto.md`, `skills/delivery/workflows/delivery-ledger.md`, stage specs, stage skills) and states that every bundled file is live.

3. **Exact placeholder glitch replacements.** Each leftover substitution artifact is replaced with plain, accurate prose without changing workflow behaviour:
   - `skills/delivery/workflows/epic-to-backlog.md`:
     - Remove `Terms: see [NOTES.md](../NOTES.md).`
     - `- the runtime or the runtime opened with cwd = **target repo**` -> `- A runtime session opened with cwd = **target repo**`
     - `output directory\nthe directory printed by \`groom-paths.ts\`` -> `the output directory printed by \`groom-paths.ts\``
     - `` | `the directory printed by groom-paths.ts*.md` drafts | `` -> `` | `*.md` drafts in the directory printed by `groom-paths.ts` | ``
     - `Next workflow: [ticket-to-mr](ticket-to-mr.md) / [delivery-orchestrator](delivery-orchestrator.md)` -> `Next workflow: [ticket-to-mr](ticket-to-mr.md)`
     - `1. Shell into target-repo the runtime with this delivery pack loaded` -> `1. Start a runtime session in the target repository with this delivery pack loaded`
     - `` optional file under `the directory printed by groom-paths.tstracker-keys.md` `` -> `` optional `tracker-keys.md` file in the directory printed by `groom-paths.ts` ``
   - `skills/delivery/workflows/ticket-to-mr.md`:
     - Remove `Terms in [NOTES.md](NOTES.md) are historical reference only.`
     - `a draft-ready the tracker story` -> `a draft-ready tracker story`
     - `in a\nthe runtime or the runtime session` -> `in a runtime session`
     - `one cwd / worktree / the runtime session` -> `one cwd / worktree / runtime session`
   - `skills/delivery/workflows/mr-review-to-ready.md`:
     - Remove `Terms: see [NOTES.md](../NOTES.md).`
     - Intro: `In the runtime compose \`/code-review-max\` and \`/mr-review\`; in\nthe runtime compose native \`/code-review max\` and \`/mr-review\`.` -> `Compose \`/code-review-max\` (or a host's native \`/code-review max\`) and \`/mr-review\`.`
     - Step 1: replace the two back-to-back `the runtime:` blocks and `Example in this runtime:` line with one fenced `/code-review-max !<iid>` block plus one line: `Or run a host's native \`/code-review max !<iid>\` when available. Example: \`/code-review-max !740\`.` Both `/code-review-max` and host-native `/code-review max` survive; lightweight `/code-review` stays rejected.
     - Error recovery row: `Tell operator to run \`/code-review-max !<iid>\` in this runtime or native \`/code-review max !<iid>\` in the runtime; stop` -> `Tell operator to run \`/code-review-max !<iid>\` (or a host's native \`/code-review max !<iid>\` when available); stop`
     - Error recovery row: `Only the runtime \`/code-review\` findings exist` -> `Only lightweight \`/code-review\` findings exist`
     - Out of scope: `the tracker transitions` -> `tracker transitions`
     - Implementer note 1: `Enforce ordering: code-review-max → mr-review in this runtime, or native\n   code-review max → mr-review in the runtime.` -> `Enforce ordering: \`/code-review-max\` (or a host's native \`/code-review max\`) → \`/mr-review\`.`

4. **Single bundled papercut reference at `skills/delivery/reference/papercut.md` (new).** `skills/delivery/reference/` is already installed alongside `workflows/` and holds delivery's on-demand references (`skills/delivery/reference/decision-brief.md`, `skills/delivery/reference/entries.md`, `skills/delivery/reference/fan-out-brief.md`, `skills/delivery/reference/help.md`, `skills/delivery/reference/levels.md`, `skills/delivery/reference/orchestration.md`, `skills/delivery/reference/work-item-choice.md`, `skills/delivery/reference/async-answers.md`).
   - `skills/delivery/reference/papercut.md` (new) uses heading `# Papercut after one failed recovery` and holds the verbatim `PAPERCUT_FILE_INVOCATION` command (`bun "${FACTORY_ROOT}/scripts/papercut.ts" file <repoRoot> <run-id> --stage <stage> --script <script-or-skill> --tried <text> --expected <text> --actual <text> --fix <text> --severity <friction|bug|docs>`), the `<state-root>/runs/<run-id>/papercuts/` path, the `before any second blind retry` trigger, the `no work item, merge request, or forge note` local-only rule, and the first-recovery-success exemption unchanged.
   - Each of the four recovery-gated workflows (`auto.md`, `ticket-to-mr.md`, `mr-review-to-ready.md`, `pipeline-monitoring.md`) keeps `## Papercut after one failed recovery` followed by one pointer paragraph referencing `../reference/papercut.md` (relative from `skills/delivery/workflows/`), keeping `before any second blind retry` and that workflow's escalation phrase (`a stage auto dispatched`, `execute`, `address-comments`, `pipeline monitoring`) and omitting the inline `papercut.ts file` command block.
   - In `skills/delivery/workflows/auto.md`, only lines 453-457 (the duplicated papercut command paragraphs between `## Papercut after one failed recovery` and `### After friction`) are replaced; `### After friction` and `### Sampled failure retros` stay intact immediately below.

5. **Targeted removal of echoed trailing stage invariants.** Only `skills/execute/SKILL.md` (`12. **Invariants.**`), `skills/address-comments/SKILL.md` (`9. **Invariants.**`), and `skills/groom/SKILL.md` (`### Step 11 - Invariants this command holds`) end with trailing invariants sections. Every rule in those trailing items is already enforced elsewhere:
   - `skills/execute/SKILL.md`: `## Hard rules for this stage` covers draft-only post-approval MRs and never merging, closing, or resolving threads; Step 11 forbids `/openspec-archive` and bypassing `factory/scripts/forge-provider.ts` with a provider-native helper or raw forge API; `factory/RUNTIME.md` and `factory/scripts/workflow-contracts.test.ts` ("generic skills and docs never name a provider-native forge helper" and "execute finds, creates, and notes through exact forge-provider calls") enforce exact `forge-provider.ts` usage.
   - `skills/address-comments/SKILL.md`: `## Hard rules for this stage` covers one reply per assessed thread, replay safety across re-entries, never resolving threads, never merging or closing, and never moving the ticket; Step 8 covers staying draft under `[addressed !N]` and Stage 3 owning undraft; `factory/RUNTIME.md` and `factory/scripts/workflow-contracts.test.ts` ("address-comments finds, drafts, reads discussions, and replies through exact calls") enforce exact `forge-provider.ts` usage.
   - `skills/groom/SKILL.md`: Steps 4, 5, and 7, `skills/groom/reference/prd-and-splits.md`, and `factory/agents/groom-writer.md` already state every Step 11 bullet.
   - `skills/code-review-max/SKILL.md` has no top hard-rules section and its `## Never` is uniquely tested in `factory/scripts/workflow-contracts.test.ts`; it stays untouched. All non-exempt workflows under `skills/delivery/workflows/` retain `## Never`, `## Terminal stops`, and `## Ledger writes`.

6. **Cleaning up `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts`.**
   - In `skills/delivery/checks/delivery-specs.test.ts`: remove `HISTORICAL_FILES`, `DELIVERY_HISTORICAL_INDEPENDENCE`, the temp-copy test that overwrote `skills/delivery/workflows/NOTES.md` and `delivery-orchestrator.md`, `"delivery-orchestrator.md"` from `LEGACY_SECTION_EXEMPT`, `NOTES.md` from `HANDOFF_DOCS`, and `spec("NOTES.md")` from the `candidates/`/`versions/` test. Replace with direct assertions that `SKILL.md` `## Source of truth` names only live sources and contains no `NOTES.md`, `delivery-orchestrator.md`, or `non-actionable` warning, that neither retired file exists under `skills/delivery/workflows/`, that no live file references them, and a `checkoutOnly` test asserting `docs/history/NOTES.md` and `docs/history/delivery-orchestrator.md` exist with their non-actionable markers.
   - In `factory/scripts/workflow-contracts.test.ts`: remove `notes` and `orchestrator` reads and their `genericDocs` entries. Update `describe("papercut reporting")` to assert `skills/delivery/reference/papercut.md` carries `PAPERCUT_CALL`, every flag from `PAPERCUT_FILE_INVOCATION`, `before any second blind retry`, `no work item, merge request, or forge note`, and `<state-root>/runs/<run-id>/papercuts/`, while each of the four workflows has `## Papercut after one failed recovery`, `../reference/papercut.md`, and `before any second blind retry`, and does NOT contain `PAPERCUT_CALL`. Add contract assertions that `skills/delivery/workflows/epic-to-backlog.md`, `skills/delivery/workflows/ticket-to-mr.md`, and `skills/delivery/workflows/mr-review-to-ready.md` match none of the placeholder-glitch regexes, and that `skills/execute/SKILL.md` and `skills/address-comments/SKILL.md` match no `/^\d+\.\s+\*\*Invariants\.\*\*/m` while `skills/groom/SKILL.md` does not match `/^###\s+Step\s+11\s+-\s+Invariants/m`.

## Test seams

Authorized under the frozen run contract (`continuous-delivery: yes`). Two existing test seams give the smallest complete steady-state proof without introducing any new test harness:

- **Seam A: `skills/delivery/checks/delivery-specs.test.ts` (run both directly and from a fresh install via `factory/scripts/installed-contract-suite.test.ts`)**
  - Covers: `delivery-workflow-authority` scenarios (`Installed skills expose only live workflow sources`, `Historical workflow records live in checkout history documentation`, `Live contract suite runs against installed skills without historical files`, and the required-workflow-sections half of `Stage skills omit duplicated trailing invariants while required sections remain intact`).
  - Why smallest complete proof: runs automatically against both the git checkout and an `install.sh` target directory, so it verifies both packaging exclusion and live-source authority in one place.
  - Catches: retired history files reappearing under `skills/`, warnings or links to them reappearing in `skills/delivery/SKILL.md` or live workflows, missing `docs/history/` files in checkout, or accidental deletion of required `## Never`/`## Terminal stops`/`## Ledger writes` sections.
  - Misses: prose glitches in stage workflows outside authority checks and cross-skill invariants outside `skills/delivery/` (covered by Seam B).

- **Seam B: `factory/scripts/workflow-contracts.test.ts`**
  - Covers: `papercut-reporting` scenarios (`Second blind retry is blocked until a papercut exists`, `First recovery success needs no papercut`, `All four recovery-gated workflows share one bundled papercut reference`, `Auto retains its after-friction and sampled-retro subsections`) and `delivery-workflow-authority` scenarios (`Live workflows contain zero placeholder glitches`, `Stage skills omit duplicated trailing invariants while required sections remain intact`).
  - Why smallest complete proof: already owns the papercut contract block (`describe("papercut reporting")`) and reads all stage `SKILL.md` files and live workflows directly.
  - Catches: re-duplicating the `papercut.ts file` command block across workflows, flag drift between `PAPERCUT_FILE_INVOCATION` and `skills/delivery/reference/papercut.md`, dropping `### After friction` or `### Sampled failure retros` from `auto.md`, reintroducing sed-style placeholder glitches or duplicated `the runtime:` blocks, or re-adding trailing duplicated invariants to `execute`, `address-comments`, or `groom`.
  - Misses: `install.sh` packaging behaviour in an isolated install root (covered by Seam A + `factory/scripts/installed-contract-suite.test.ts`).

- **Existing verification suites (no new mocks or fakes needed):** `factory/scripts/skill-quality.test.ts`, `factory/scripts/skill-size.test.ts`, `factory/scripts/installed-contract-suite.test.ts`, `factory/scripts/install-packaging.test.ts`, and `bun run check` (`tsc` + `biome`).

## Rejected alternatives

- **Keep `NOTES.md` and `delivery-orchestrator.md` inside `skills/delivery/workflows/` with shorter warnings:** rejected because the acceptance criteria require that neither retired file exists in the installed skills tree and no live skill warns readers to ignore them.
- **Put the shared papercut reference under `factory/reference/` instead of `skills/delivery/reference/`:** rejected because `papercut.md` is referenced exclusively by workflows inside `skills/delivery/workflows/`, which already resolve peer references via relative links into `skills/delivery/reference/`, avoiding cross-directory `FACTORY_ROOT` indirection.
- **Remove `## Never` from `skills/code-review-max/SKILL.md` or live delivery workflows:** rejected because `skills/code-review-max/SKILL.md` has no top hard-rules section (its `## Never` is uniquely tested in `factory/scripts/workflow-contracts.test.ts`) and live workflow `## Never` / `## Terminal stops` / `## Ledger writes` sections are explicitly out of scope and enforced by `skills/delivery/checks/delivery-specs.test.ts`.
- **Keep the `DELIVERY_HISTORICAL_INDEPENDENCE` temp-copy test overwriting `skills/delivery/workflows/NOTES.md`:** rejected because planting retired files back into `skills/delivery/workflows/` tests a state that is now forbidden by the authority contract itself.
- **Edit `NOTES.md` or `delivery-orchestrator.md` to fix their internal relative links after moving to `docs/history/`:** rejected because the work item explicitly puts any change to the content of the two history files out of scope.
- **Delete the native `/code-review max` option from `skills/delivery/workflows/mr-review-to-ready.md`:** rejected because hosts with a native `/code-review max` pass remain supported; only the duplicated `the runtime:` block and garbled prose are cleaned up.

## Risks / Trade-offs

- [Other tests or docs still read `skills/delivery/workflows/NOTES.md` or `delivery-orchestrator.md`] → Verified via repository-wide grep; only `skills/delivery/checks/delivery-specs.test.ts` and `factory/scripts/workflow-contracts.test.ts` read them, and both are updated in this change. `README.md` line 453 ("Historical workflow notes are non-actionable.") is checkout documentation, not a live skill, and has no test asserting against it.
- [Shortening papercut blocks could break `skill-quality.ts` allowlist checks] → `skill-quality.ts` checks numbered steps in `Start`/`The loop`/`Steps`/`Wait without polling` and the `## Error recovery` table; none of those sections is removed, and `skill-quality.test.ts` runs as part of `bun run test`.
- [Removing `skills/groom/SKILL.md` Step 11 could drop a unique rule] → Verified that every bullet of Step 11 already appears in Steps 4, 5, and 7 of `skills/groom/SKILL.md`, `skills/groom/reference/prd-and-splits.md`, and `factory/agents/groom-writer.md`, and `workflow-contracts.test.ts` asserts those locations directly.
