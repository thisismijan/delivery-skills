## Context

The delivery skills pack installs eight skills (`address-comments`, `code-review-max`, `delivery`, `draft`, `execute`, `groom`, `mr-review`, and `openspec-archive`) whose YAML frontmatter `description` fields are loaded into every session where the pack is installed. Those eight descriptions currently total 3,060 characters. In addition, the four stage skills with `reference/` directories (`draft`, `execute`, `address-comments`, and `code-review-max`) currently contain 24 micro-reference files under 1,024 bytes, forcing separate file reads for single-rule edge cases and fragmenting related rare branches across many tiny files.

Existing contracts constrain this refactor:
- `factory/scripts/skill-metadata.ts` enforces portable frontmatter keys and requires a `Not for` sentence on `groom`, `draft`, `execute`, and `address-comments`.
- `factory/scripts/workflow-contracts.test.ts` enforces exact trigger/non-trigger shapes (`Use when`, `Not for`, `a question about what a ticket means`, `Use when the operator asks to `, `or the delivery conductor dispatches this stage.`, `Not for a question about `, no `: `, no em/en dashes in `groom`/`draft` trigger clauses), exact `execute/reference/` file headers (`# <title>\n\nThis applies `), and per-skill reference pointer coverage.
- `factory/scripts/skill-size.ts` enforces recorded byte ceilings in `factory/skill-size-ceilings.json` for every `skills/*/SKILL.md`.
- `skills/delivery/checks/delivery-specs.test.ts` runs both from a checkout and from a fresh `install.sh` installation and reads `code-review-max` references directly.

## Goals / Non-Goals

**Goals:**
- Reduce total frontmatter `description` characters across all eight `SKILL.md` files from 3,060 to at most 1,600 (each skill at most 280 characters) while preserving every trigger, non-trigger, and portable-metadata contract.
- Eliminate all 24 micro-reference files under 1,024 bytes across the stage skills (`draft`, `execute`, `address-comments`, and `code-review-max`) by inlining the 4 trivial single-rule files into their parent `SKILL.md` and consolidating the remaining 20 rare-branch files into cohesive per-skill references >= 1,024 bytes.
- Guarantee via steady-state tests that every `reference/<name>.md` pointer in any `skills/*/SKILL.md` resolves to an existing file and that no stage-skill reference file is orphaned or under 1,024 bytes.
- Keep every `SKILL.md` strictly below its previous byte ceiling and lower `factory/skill-size-ceilings.json` to the new exact byte sizes.

**Non-Goals:**
- Changing any gate behavior, script CLI, or subagent prompt.
- Moving large multi-step reference guides (>= 1 KB) into `SKILL.md`.
- Changing skill count, skill names, or `skills/delivery/reference/` (which includes `papercut.md`, shared across four workflows, and `async-answers.md`, referenced by the conductor's budget section).

## Decisions

### 1. Frontmatter descriptions across all 8 skills

Tighten every `description:` line in `skills/*/SKILL.md` while satisfying `skill-metadata.ts` and `workflow-contracts.test.ts`:
- `skills/address-comments/SKILL.md` (536 -> 221 chars): `Address MR review comments test-first and reply per thread. Use when the operator asks to address MR comments or types /address-comments, or the delivery conductor dispatches this stage. Not for a question about a comment.`
- `skills/execute/SKILL.md` (532 -> 251 chars): `Build an approved OpenSpec change test-first, pass holdout review, and open a draft MR. Use when the operator asks to build a change or types /execute, or the delivery conductor dispatches this stage. Not for a question about a change, spec, or review.`
- `skills/delivery/SKILL.md` (461 -> 127 chars): `Thin conductor for the delivery lifecycle and end-to-end auto runs, tracked in a run ledger. Use when the user types /delivery.`
- `skills/groom/SKILL.md` (384 -> 192 chars): `Turn an idea, HLD, or PRD into small ticket drafts ready for /draft. Use when the operator asks to groom work into ticket drafts, or types /groom. Not for a question about what a ticket means.`
- `skills/draft/SKILL.md` (361 -> 190 chars): `Assess a work item, check feasibility, and author its OpenSpec change. Use when the operator asks to draft or spec a work item, or types /draft. Not for a question about what a ticket means.`
- `skills/code-review-max/SKILL.md` (325 -> 137 chars): `First-pass correctness review at a pinned head using read-only lenses. Use when the user types /code-review-max or /delivery review runs.`
- `skills/mr-review/SKILL.md` (314 -> 190 chars): `Second-pass approach review after code-review-max; merges both passes and publishes findings via the forge provider. Use when the user types /mr-review or asks to review a change's approach.`
- `skills/openspec-archive/SKILL.md` (147 -> 92 chars): `Archive a completed OpenSpec change. Use when the user asks to archive a change after merge.`

Total drops from 3,060 to 1,400 characters (-1,660 chars, -54.2%).

### 2. Micro-reference inlining and per-skill consolidation

Every stage-skill reference file under 1,024 bytes is either inlined (single-rule note) or consolidated into a cohesive per-skill reference file >= 1,024 bytes:

1. **`skills/draft/`** (13 -> 7 reference files; 7 under 1 KB -> 0):
   - Inline `readiness-skip.md` (442 B) into step 7c of `skills/draft/SKILL.md`, keeping the exact `skip id already recorded: first-pass-reviewer-<work-item-key>`, exit 1, continue, never invent/use a different skip id, and stop-on-other-failure rules.
   - Create `skills/draft/reference/spec-authoring-cases.md` (new) (~2.6 KB) grouping `seam-options.md` (`## Seam options`), `held-out-samples.md` (`## Held-out samples`), `design-record.md` (`## Design record`), and `durable-scenarios.md` (`## Durable scenarios`).
   - Fold `feasibility-analyst.md` (899 B) into `skills/draft/reference/scripted-verdicts.md` under `## Feasibility dispatch`.
   - Fold `unnamed-load.md` (978 B) into `skills/draft/reference/bounced-tickets.md` under `## Ambiguous load`.
   - Update pointers in `skills/draft/SKILL.md` steps 0, 4, 5a, and 7.

2. **`skills/execute/`** (9 -> 4 reference files; 6 under 1 KB -> 0):
   - Inline `red-zones.md` (539 B) into step 2a of `skills/execute/SKILL.md` (covering both step 2a `check` and step 9 `check-diff`), preserving the `red-zone <changeName>` Approvals rule and `` `continuous-delivery: yes` and invoking this command do not ``.
   - Create `skills/execute/reference/execution-edge-cases.md` (new) (~3.5 KB, starting `# Execution edge cases\n\nThis applies ...`) grouping `characterization.md` (`## Characterization pass`), `model-selection.md` (`## Implementation model edge cases`), `test-contradicts-spec.md` (`## A test that contradicts the spec`), `held-out-samples.md` (`## Held-out samples`), and `verdict-routes.md` (`## Verdict routes other than approve`).
   - Update pointers in `skills/execute/SKILL.md` steps 2a, 3c, 6, 8, and 11.

3. **`skills/address-comments/`** (8 -> 4 reference files; 6 under 1 KB -> 0):
   - Inline `also-at.md` (504 B) into step 6 of `skills/address-comments/SKILL.md`, preserving every rule for fixing all listed instances in the same commit/round, test coverage, and naming every fixed or non-defect location in the reply.
   - Create `skills/address-comments/reference/scoping-and-reentry.md` (new) (~2.1 KB) grouping `gate-evidence-reuse.md` (`## Reusing persisted gate evidence`), `scope-rules.md` (`## How scoping marks a comment outdated`), and `empty-scope.md` (`## No comments in scope`).
   - Create `skills/address-comments/reference/scripted-fixes.md` (new) (~1.9 KB) grouping `suggestion-apply.md` (`## Applying a suggestion fence`) and `mechanical-edit-unit.md` (`## Mechanical-edit units for an action comment`).
   - Update pointers in `skills/address-comments/SKILL.md` steps 3, 4, 5, and 6.

4. **`skills/code-review-max/`** (11 -> 7 reference files; 5 under 1 KB -> 0):
   - Inline `risk-zones.md` (313 B) into `## Parallel review` of `skills/code-review-max/SKILL.md`, preserving the `` `zones.red` path into the fan-out input as `redZones` `` and `zones.yellow` summary rules.
   - Create `skills/code-review-max/reference/edge-cases.md` (new) (~2.6 KB) grouping `second-family.md` (`## Second family`), `no-lenses.md` (`## No lenses`), `coverage-repair.md` (`## Coverage repair`), and `variant-search.md` (`## Variant search`).
   - Update pointers in `skills/code-review-max/SKILL.md` (`## Parallel review`, `## Check coverage`, and `### Search for variants`).

### 3. Ceilings and contract tests

Lower all eight entries in `factory/skill-size-ceilings.json` to their new post-edit byte sizes so `factory/scripts/skill-size.ts check` locks in the reductions without needing any raise.

Update existing reference path assertions in:
- `factory/scripts/workflow-contracts.test.ts` (draft, execute, address-comments, code-review-max reference loaders and pointer lists)
- `skills/delivery/checks/delivery-specs.test.ts` (`CODE_REVIEW_MAX_NO_LENSES` -> `skills/code-review-max/reference/edge-cases.md` section `## No lenses`)
- `factory/scripts/risk-zones.test.ts` (`skills/execute/SKILL.md` and `skills/code-review-max/SKILL.md` inline zone rules)
- `factory/scripts/second-family.test.ts` (`skills/code-review-max/reference/edge-cases.md`)
- `factory/scripts/subagent-outputs.test.ts` (`skills/code-review-max/reference/edge-cases.md`)
- `factory/scripts/variant-search.test.ts` (`skills/code-review-max/reference/edge-cases.md` and `skills/address-comments/SKILL.md` inline Also-at rule)
- `factory/scripts/explorer-context.test.ts` (`skills/draft/reference/scripted-verdicts.md`)
- `factory/scripts/first-pass-readiness.test.ts` (`skills/draft/SKILL.md` inline step 7c skip-id recovery)
- `factory/scripts/characterize.test.ts` (`skills/execute/reference/execution-edge-cases.md`)
- `factory/scripts/rejected-alternatives.test.ts` (`skills/draft/reference/spec-authoring-cases.md` section `## Design record`)

### 4. Test Seams

We reuse three existing test seams (no new production scripts or abstractions needed):
1. **`factory/scripts/skill-metadata.test.ts`** (existing seam for frontmatter parsing and metadata rules): add steady-state pack description budget assertions (total description characters across all eight skills <= 1,600 and each skill <= 280) alongside existing `skillMetadataIssues` and `coveredSkillIssues` checks.
   - *Catches*: description bloat regressions, malformed frontmatter, missing `Not for` clauses.
   - *Misses*: semantic quality of host skill-routing decisions on live prompts.
2. **`factory/scripts/workflow-contracts.test.ts` & per-skill contract tests + `skills/delivery/checks/delivery-specs.test.ts`** (existing seams for skill prose and reference contracts): update reference file reads to the consolidated paths, and add a pack-wide pointer-resolution and stage-skill 1 KB minimum-size contract test covering all `skills/*/SKILL.md` pointers and all `skills/{draft,execute,address-comments,code-review-max,groom}/reference/*.md` files.
   - *Catches*: broken `reference/<name>.md` pointers, orphaned reference files, re-introduction of trivial <1 KB stage-skill micro-references, loss of any behavioral rule during consolidation or inlining, and installed-pack breakage (via `installed-contract-suite.test.ts`).
   - *Misses*: prose clarity beyond asserted behavioral rules.
3. **`factory/scripts/skill-size.test.ts`** (existing seam for `factory/skill-size-ceilings.json`): verifies every `SKILL.md` fits within its lowered ceiling.
   - *Catches*: accidental `SKILL.md` growth when inlining micro-references.
   - *Misses*: sizes of workflow files or subagent prompts (explicitly deferred to `LOCAL-8`).

## Rejected alternatives

- **Inline all 24 under-1-KB files directly into `SKILL.md`:** rejected because inlining 14+ KB of rare-branch procedures across the four stage skills would blow past every `SKILL.md` size ceiling and increase cold-start token load on the common path.
- **Create a single cross-skill stage-edge-cases file under factory/reference:** rejected because each stage skill is packaged with its own relative `reference/` folder (verified by per-skill pointer contracts and portable install layout), and cross-skill grouping would load unrelated stages' rules on every rare-path read.
- **Modify `skills/delivery/reference/` (`papercut.md`, `async-answers.md`, `work-item-choice.md`):** rejected because `papercut.md` was intentionally extracted by `LOCAL-6` as the canonical shared reference for four workflows, `async-answers.md` sits in the conductor's budget section modified by sibling slice `LOCAL-2`, and the work item targets stage-skill micro-references under 1 KB.
- **Keep `unnamed-load.md` (978 B) or `mechanical-edit-unit.md` (990 B) as standalone sub-1-KB files:** rejected because leaving files under 1,024 bytes would weaken the 1 KB steady-state floor and leave ambiguous exceptions for future maintainers.

## Risks / Trade-offs

- **Risk:** Updating `skills/delivery/SKILL.md` frontmatter and `factory/skill-size-ceilings.json` overlaps with sibling slices (`LOCAL-2`, `LOCAL-4`) that also touch `SKILL.md` files and ceilings.
  - **Mitigation:** Touch only the frontmatter `description:` line in `skills/delivery/SKILL.md`, `skills/groom/SKILL.md`, `skills/mr-review/SKILL.md`, and `skills/openspec-archive/SKILL.md`, keeping diffs minimal and easy to rebase/merge.
- **Risk:** A test in the installed contract suite (`delivery-specs.test.ts` run via `installed-contract-suite.test.ts`) could still read an old micro-reference filename.
  - **Mitigation:** Update `delivery-specs.test.ts` and run the full `bun run check && bun run test` suite (which includes `installed-contract-suite.test.ts`).
