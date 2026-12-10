## Context

Today `skills/delivery/workflows/auto.md` (32,422 bytes) embeds the 22-data-row
`### Next step by status` table (`no ledger yet` plus all 21 bracketed status
tags defined in `skills/delivery/workflows/delivery-ledger.md`, totaling 24
lines with the header and separator). Both `skills/delivery/SKILL.md` (currently
22,564 bytes, matching its recorded ceiling of 22,564 in
`factory/skill-size-ceilings.json`) and `skills/delivery/reference/entries.md`
tell the conductor to read `workflows/auto.md` to write the `Next:` line at the
end of every single-step command and status report. At runtime,
`factory/scripts/next-action.ts` calls `readAuto()` to parse
`### Next step by status` out of `workflows/auto.md`, and
`skills/delivery/checks/delivery-specs.test.ts` parses the same table from
`AUTO` in five test sites.

Because `install.sh` copies each directory under `skills/` recursively with
`cp -R`, placing the extracted file at
`skills/delivery/reference/next-step-table.md` (new) packages it automatically
for both checkout runs and fresh installs, with no changes needed in
`install.sh` or `factory/scripts/install-packaging.test.ts`.
`factory/scripts/skill-quality.ts` checks `skills/delivery/workflows/auto.md`
only for numbered, soft-verified steps in `## Start` and `## The loop` plus its
`## Error recovery` table; moving the Markdown status table out of
`### Next step by status` does not violate any `skill-quality.ts` rule.

## Goals / Non-Goals

**Goals:**
- Extract the exact 22-data-row `### Next step by status` table (`no ledger yet`
  plus all 21 bracketed ledger status tags) verbatim into
  `skills/delivery/reference/next-step-table.md` (new) as the sole source of
  truth.
- Point `skills/delivery/SKILL.md`, `skills/delivery/reference/entries.md`,
  `skills/delivery/workflows/auto.md`, and `factory/scripts/next-action.ts` at
  `reference/next-step-table.md` (the skill-relative path to
  `skills/delivery/reference/next-step-table.md` (new)).
- Keep `skills/delivery/SKILL.md` at or below its current 22,564-byte ceiling
  (measured by `currentSizes()` in `factory/scripts/skill-size.ts`), and if it
  shrinks, record the lowered size in `factory/skill-size-ceilings.json` via
  `bun factory/scripts/skill-size.ts raise skills/delivery/SKILL.md`.
- Preserve all existing status-tag mappings, wording, `skill-quality.ts`
  checks on `skills/delivery/workflows/auto.md`, and installed contract suite
  parity.

**Non-Goals:**
- Adding or removing any status row or changing any status-to-step mapping or
  `Next:` output wording.
- Moving any other section out of `skills/delivery/workflows/auto.md`
  (`**An open needs-validation item.**`, `**Review rounds.**`, `**Archive.**`,
  `**Land.**`, `### Choosing a key`, `## Error recovery`, `## Never`) or
  touching `skills/delivery/workflows/delivery-ledger.md` or
  `skills/delivery/SDLC-CONSTITUTION.md`.
- Adding workflow-file size ceilings (deferred to a later slice).

## Decisions

### 1. Dedicated reference path and heading

- Place the extracted table at `skills/delivery/reference/next-step-table.md`
  (new), matching the existing bundled references (`skills/delivery/reference/entries.md`,
  `skills/delivery/reference/help.md`, `skills/delivery/reference/levels.md`,
  `skills/delivery/reference/decision-brief.md`).
- Open the file with `# Next-step status table`, a one-line "Read this when..."
  cue, and the `### Next step by status` heading followed by the exact 24-line
  Markdown table (header, separator, `no ledger yet`, and the 21 bracketed
  status rows copied verbatim from `skills/delivery/workflows/auto.md`).
  Keeping the `### Next step by status` heading lets `section(...)` parsers in
  `factory/scripts/next-action.ts` and
  `skills/delivery/checks/delivery-specs.test.ts` reuse the exact heading
  lookup without introducing a second parser format.

### 2. Conductor, entries, and auto pointers

- **`skills/delivery/SKILL.md`**:
  - Under `## Source of truth`:
    - Keep `` `workflows/auto.md` `` in the authority order (required by the
      existing `workflow authority` and `ready waves` tests in
      `skills/delivery/checks/delivery-specs.test.ts`), alongside
      `` `reference/next-step-table.md` ``.
    - Replace the load sentence so it instructs the conductor to read
      `reference/next-step-table.md` for Next lines and `workflows/auto.md`
      only for `auto` (and no longer says to read `workflows/auto.md` for the
      Next line).
  - Under `### Every other entry`:
    - Replace `` from the next-step table in `workflows/auto.md` `` with
      `` from `reference/next-step-table.md` `` so that section contains
      `reference/next-step-table.md` and does not contain `workflows/auto.md`.
  - Keep the revised wording concise so `skills/delivery/SKILL.md` stays at or
    below 22,564 bytes; if its byte size drops below 22,564, update
    `factory/skill-size-ceilings.json` with
    `bun factory/scripts/skill-size.ts raise skills/delivery/SKILL.md` (which
    writes the exact current `statSync(path).size` for that skill).
- **`skills/delivery/reference/entries.md`**:
  - Under `## Single steps`, `## Entry B — Resume` (step 5), and
    `## Entry S — Status`, replace references to `workflows/auto.md` /
    `the auto next-step table` with `` `reference/next-step-table.md` `` so
    each of those three sections names `reference/next-step-table.md` and does
    not contain `workflows/auto.md`.
- **`skills/delivery/workflows/auto.md`**:
  - Update the intro note (line 18), step 4 of `## The loop` (preserving its
    `Verify` cue for `factory/scripts/skill-quality.ts`), and
    `### Next step by status` to point to `reference/next-step-table.md`.
  - Remove the 24-line Markdown table from `### Next step by status` so
    `skills/delivery/workflows/auto.md` contains zero status-table rows
    (`| \`[...]\``), while keeping `**An open needs-validation item.**`,
    `**Review rounds.**`, `**Archive.**`, `**Land.**`, and all later sections
    intact.

### 3. `factory/scripts/next-action.ts` table loader

- Replace `readAuto()` with `readNextStepTable()`, reading
  `join(skillRoot(), "reference", "next-step-table.md")`.
- `nextVerbForStatus` parses
  `section(readNextStepTable(), "### Next step by status")`.
- Because `skillRoot()` already checks `DELIVERY_SKILL_ROOT`, then installed
  `../delivery`, then checkout `../skills/delivery`, no CLI argument or
  environment contract changes.

### 4. Exact table-check sites in `skills/delivery/checks/delivery-specs.test.ts`

All five table-reading sites in `skills/delivery/checks/delivery-specs.test.ts`
are re-pointed from `AUTO` to a new top-level constant
`NEXT_STEP_TABLE = readFileSync(join(ROOT, "reference", "next-step-table.md"), "utf8")`:
1. `describe("auto")` (`table = section(NEXT_STEP_TABLE, "### Next step by status")`, checking all 21 ledger tags + `no ledger yet` + `[go !N]`/`[merged !N]` asks).
2. `describe("stage 3 readiness")` -> `"the ledger and auto table send addressed tickets to review"`.
3. `describe("interrupted execute recovery")` -> `"auto recovers executing instead of only waiting while the build runs"` (reading the `` | `[executing]` `` row from `NEXT_STEP_TABLE`).
4. `"auto routes ready, no-go and go through the comment check"` (reading `[ready !N]`, `[no-go !N]`, `[go !N]` rows from `NEXT_STEP_TABLE`, while keeping the `never one round per thread` assertion on `AUTO`).
5. `"auto routes an open item to the operator and names the acknowledgement classification"` (reading the `` `[no-go !N]` `` row from `NEXT_STEP_TABLE`, while keeping the `` `acknowledgement` `` assertion on `AUTO`).

No other test in `skills/delivery/checks/delivery-specs.test.ts` reads the status
table or asserts a single-step pointer to `workflows/auto.md`: `workflow
authority` checks `## Source of truth` for `` `workflows/auto.md` `` and
`/next-step table|auto\.md/i`, `ready waves` checks `SKILL` for
`` `workflows/auto.md` `` and `` `reference/entries.md` ``, and `Entry B` checks
`NEXT_ACTION_INVOCATION`. All three continue to pass.

### 5. Test seam decision

- **Selected seams** (existing, highest stable public seams):
  1. `factory/scripts/next-action.test.ts` calling `selectNextAction` (adding a
     test with a temporary `DELIVERY_SKILL_ROOT` whose `workflows/auto.md` is
     empty/absent while `SKILL.md` and `reference/next-step-table.md` are
     copied from the pack) — proves `next-action.ts` resolves statuses strictly
     from `reference/next-step-table.md` with no fallback to `workflows/auto.md`.
  2. `skills/delivery/checks/delivery-specs.test.ts` (run from checkout and
     from a fresh install via `factory/scripts/installed-contract-suite.test.ts`)
     — re-points the five table tests to `NEXT_STEP_TABLE` and adds assertions
     proving:
     - `SKILL.md` `### Every other entry` and `entries.md` `## Single steps`,
       `## Entry B — Resume`, and `## Entry S — Status` name
       `reference/next-step-table.md` and do not contain `workflows/auto.md`,
       and `SKILL.md` `## Source of truth` directs Next-line lookups to
       `reference/next-step-table.md` while reserving `workflows/auto.md` for
       `auto`;
     - every status tag in `skills/delivery/workflows/delivery-ledger.md`
       matches an entry in `NEXT_STEP_TABLE`;
     - `skills/delivery/workflows/auto.md` points to
       `reference/next-step-table.md` under `## The loop` and
       `### Next step by status` and contains no status-table rows
       (`/^\| `\[/m` is false).
  3. `factory/scripts/workflow-contracts.test.ts` — re-points the two table-row
     assertions (`[go !N]` land row and `[paused: budget]` `raise-ceiling` row)
     from `auto` to `skills/delivery/reference/next-step-table.md`.
  4. `factory/scripts/skill-size.test.ts`, `factory/scripts/skill-quality.ts`,
     and `factory/scripts/install-packaging.test.ts` — prove `SKILL.md` stays
     within its ceiling, `auto.md` keeps passing quality checks, and fresh
     installs include the new reference file.
- **Why this is the smallest complete proof:** It reuses the exact existing
  contract and unit test suites with zero new test harnesses and only one
  temporary `DELIVERY_SKILL_ROOT` fixture in `factory/scripts/next-action.test.ts`.
- **Coverage limits (what each seam catches and misses):**
  - `factory/scripts/next-action.test.ts` catches broken table path resolution,
    heading lookup errors, or accidental reads from `workflows/auto.md`, but
    does not check Markdown pointers in `SKILL.md` or `entries.md`.
  - `skills/delivery/checks/delivery-specs.test.ts` catches stale pointers,
    duplicated rows in `auto.md`, and drift between `delivery-ledger.md` and
    `reference/next-step-table.md` in both checkout and installed layouts, but
    does not measure live LLM prompt token counts.
  - `factory/scripts/skill-size.test.ts` catches `SKILL.md` byte-ceiling
    regressions, but does not yet enforce ceilings on `workflows/*.md`
    (deferred to a later slice).

## Rejected alternatives

- **Keep a copy of the table in `skills/delivery/workflows/auto.md` and a second copy in `skills/delivery/reference/next-step-table.md`:** Rejected because two copies would drift and violate the acceptance criterion that `auto.md` does not duplicate rows.
- **Move the table into `skills/delivery/reference/entries.md` instead of a dedicated file:** Rejected because `entries.md` holds all entry-point procedures (`Entry 0` through `Entry S`), so `auto.md` and `next-action.ts` would have to couple to unrelated single-step prose instead of a dedicated Next-step status table reference.
- **Hard-code the status-to-verb map inside `factory/scripts/next-action.ts`:** Rejected because the repository already settled that `next-action.ts` parses the bundled Markdown table so code and documentation cannot drift.
- **Support a fallback read to `workflows/auto.md` inside `factory/scripts/next-action.ts`:** Rejected because a silent fallback could mask a missing or moved `reference/next-step-table.md` instead of failing closed.

## Risks / Trade-offs

- **Re-pointing the five `AUTO` table reads in `skills/delivery/checks/delivery-specs.test.ts`** → Update all five sites in the same change and run both `bun run test` and `factory/scripts/installed-contract-suite.test.ts`.
- **`skills/delivery/SKILL.md` byte ceiling is exact (22,564 bytes)** → Keep the revised prose concise so `skills/delivery/SKILL.md` stays at or below 22,564 bytes, and verify with `bun factory/scripts/skill-size.ts check`.
- **Fresh-install packaging** → Verify `factory/scripts/install-packaging.test.ts` and `factory/scripts/installed-contract-suite.test.ts` pass so `skills/delivery/reference/next-step-table.md` is confirmed present in installed skills directories.
