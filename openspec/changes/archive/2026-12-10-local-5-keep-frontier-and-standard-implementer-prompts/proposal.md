## Why

The frontier implementer prompt (`factory/agents/implementer-opus.md`) drifted from the standard implementer prompt (`factory/agents/implementer.md`) and lost the `## Answering review findings` section, with no automated test to catch divergence. In addition, `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md` carry non-behavioral narrative sections (`## What happens next`, `## Model`, `## Why the frontier model`, and opening paragraphs repeating the frontmatter tool allowlist) and verbose `Comment discipline` and `Test durability` rubrics that burn context tokens on every dispatch without adding behavioral rules.

## What Changes

- Copy `## Answering review findings` verbatim from `factory/agents/implementer.md` into the same position (between `## What you are given` and `## How to work`) in `factory/agents/implementer-opus.md`, so both implementer prompts share byte-for-byte identical prompt bodies and identical declared `tools:` allowlists, differing only in frontmatter `name`, `description`, and `model`.
- Add an automated parity and prompt-hygiene contract test `factory/scripts/implementer-parity.test.ts` (new) that fails if the shared body or tool allowlist of `factory/agents/implementer.md` and `factory/agents/implementer-opus.md` diverge, or if non-behavioral narrative sections reappear or hard rules and handoff headings are dropped.
- Remove non-behavioral narrative sections (`## What happens next`, `## Model`, `## Why the frontier model`, and opening-paragraph tool-allowlist restatements) from `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md`, preserving the remaining behavioral rules (never decide work is menial or ask for a cheaper model in implementers; tests must fail on assertions before implementation and load errors only complete the scaffold without changing assertions in `test-writer.md`) inside `## How to work`.
- Add a clean `## Handoff` heading above the handoff checklist in all three prompts and compress `## Comment discipline` (<= 1,100 bytes each) and the test-durability bullet in `factory/agents/test-writer.md` (<= 700 bytes) while keeping every hard rule, `## Smallest complete change`, `## Characterization mode`, `## A test sent back`, and all required handoff headings intact.
- Update `factory/CONVENTIONS.md` to document the automated implementer parity guarantee (`factory/scripts/implementer-parity.test.ts` (new), referenced as "scripts/implementer-parity.test.ts" in `factory/CONVENTIONS.md`) and note that the writer subagent prompts carry concise copies of the comment-discipline and test-durability rubrics.

## Capabilities

### New Capabilities

- `subagent-prompt-parity`: Enforces body and tool-allowlist parity between the standard and frontier implementer prompts, and keeps implementer and test-writer prompts concise and free of non-behavioral narrative without dropping hard rules or handoff headings.

### Modified Capabilities

<!-- None. Existing ste-writing and generic-skill-packaging requirements remain unchanged and verified. -->

## Impact

- Modified prompts: `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, `factory/agents/test-writer.md`.
- Modified conventions: `factory/CONVENTIONS.md`.
- New test file: `factory/scripts/implementer-parity.test.ts` (new) (reuses `parseAgent` from `factory/scripts/cursor-plugin.ts`).
- No package version file changes (neither the repository root nor `factory/package.json` tracks a pack `version` field).
- Out of scope and untouched: the six prompts carrying the compact ASD-STE100 block (`factory/agents/holdout-reviewer.md`, `factory/agents/first-pass-reviewer.md`, `factory/agents/ticket-assessor.md`, `factory/agents/feasibility-analyst.md`, `factory/agents/groom-writer.md`, `skills/code-review-max/reference/lenses.md`), all subagent `tools:` allowlists, and every other subagent prompt.
