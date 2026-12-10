## Context

`factory/agents/implementer.md` and `factory/agents/implementer-opus.md` define the standard-tier and frontier-tier implementer subagents. Both are read directly from `factory/agents/` by `factory/scripts/claude-agents.ts`, `factory/scripts/cursor-plugin.ts`, `install.sh`, and `factory/scripts/workflow-contracts.test.ts`. Because nothing compared the two prompts automatically, `factory/agents/implementer-opus.md` lost the `## Answering review findings` section that `factory/agents/implementer.md` carries.

Additionally, `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md` include non-behavioral narrative (`## What happens next`, `## Model`, `## Why the frontier model`, and opening paragraphs repeating the `tools:` frontmatter allowlist) plus verbose `## Comment discipline` (~1,970 bytes) and test-durability (~1,040 bytes) rubrics.

Neither the repository root nor `factory/package.json` tracks a pack `version` field (`factory/scripts/cursor-plugin.ts` defaults to `"0.1.0"` when `package.json` has no `version`), so this change does not edit any version field.

## Goals / Non-Goals

**Goals:**
- Copy `## Answering review findings` verbatim from `factory/agents/implementer.md` into the same position (between `## What you are given` and `## How to work`) in `factory/agents/implementer-opus.md`, and keep both files in guaranteed body and tool-allowlist parity.
- Remove non-behavioral narrative sections (`## What happens next`, `## Model`, `## Why the frontier model`, and tool-allowlist restatement prose) from `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md` while keeping the behavioral rules that previously sat inside those sections (`Never decide that the work left is menial, and never ask for a cheaper model` in implementers' `## How to work`; failing-assertion and load-error scaffold rules in `test-writer.md`'s `## How to work`).
- Compress `## Comment discipline` (<= 1,100 UTF-8 bytes) and the test-durability bullet in `factory/agents/test-writer.md` (<= 700 UTF-8 bytes) without dropping any hard rule or required handoff heading.
- Document the parity test (`factory/scripts/implementer-parity.test.ts` (new), cited as "scripts/implementer-parity.test.ts" inside `factory/CONVENTIONS.md`) and concise rubric alignment in `factory/CONVENTIONS.md`.
- Keep all existing STE, agent installer, workflow contract, and vendor-neutral boundary suites green.

**Non-Goals:**
- Modifying any of the six prompts carrying the compact ASD-STE100 block (`factory/agents/holdout-reviewer.md`, `factory/agents/first-pass-reviewer.md`, `factory/agents/ticket-assessor.md`, `factory/agents/feasibility-analyst.md`, `factory/agents/groom-writer.md`, `skills/code-review-max/reference/lenses.md`) or altering the STE block wording.
- Changing any subagent's declared `tools:` allowlist.
- Editing subagent prompts other than `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md`.
- Introducing a prompt-generation build step or adding a version field to `factory/package.json`.

## Decisions

### 1. Direct body and tool-allowlist parity test reusing `parseAgent`

`factory/scripts/cursor-plugin.ts` already exports `parseAgent(text)`, which parses frontmatter (`name`, `description`, `tools`) and returns the exact markdown `body`. Once `## Answering review findings` is copied verbatim into `factory/agents/implementer-opus.md` at the exact same position, `Never decide that the work left is menial, and never ask for a cheaper model` is kept in `## How to work` of both prompts, and the narrative sections (`## What happens next`, `## Model`, `## Why the frontier model`, and opening tool-allowlist prose) are removed, the entire post-frontmatter `body` and `tools` list of `factory/agents/implementer.md` and `factory/agents/implementer-opus.md` are byte-for-byte identical.

We add `factory/scripts/implementer-parity.test.ts` (new) (matching `factory/scripts/ste-copies.test.ts` and `factory/scripts/surface-parity.test.ts`), reusing `parseAgent` from `factory/scripts/cursor-plugin.ts`. It defines a pure helper `implementerParityIssues(standardText: string, frontierText: string): string[]` that compares `parseAgent(standardText).tools` against `parseAgent(frontierText).tools` and `parseAgent(standardText).body` against `parseAgent(frontierText).body`, returning descriptive issue strings on mismatch and `[]` when equal.

The test suite verifies:
1. `implementerParityIssues` returns `[]` on the live `factory/agents/implementer.md` and `factory/agents/implementer-opus.md`, returns `[]` when only frontmatter `name`, `description`, or `model` differ, and returns non-empty issues when body text or `tools:` diverge.
2. Both implementer prompts contain `## Answering review findings`, the delta-spec scenario rule, the public-interface-only test rule, and the no-self-downgrade rule (`Never decide that the work left is menial, and never ask for a cheaper model`) inside `## How to work`.
3. None of `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, or `factory/agents/test-writer.md` contains `## What happens next`, `## Model`, `## Why the frontier model`, or tool-allowlist restatement prose (`The tools you hold`, `no **Bash**`/`no \`Bash\``, `no MCP tools`, or `/execute` running the gate and performing git and tracker actions).
4. `factory/agents/test-writer.md` keeps the failing-assertion rule and load-error scaffold rule ("add or complete only the scaffold and change no assertion") inside `## How to work`.
5. Each prompt's `## Comment discipline` section (slice from `^## Comment discipline` to the next `^## ` heading: `## Handoff` on implementers, `## Characterization mode` on `test-writer.md`) is at most 1,100 UTF-8 bytes (`Buffer.byteLength`) and matches every hard rule (no comment unless needed; 1 to 2 lines; never longer than the code / never a file-top header; no repeating code/test name; no spec/design/contract paraphrase with at most one line naming the spec file; no history/ticket/task/MR ids; comment only non-obvious why and prefer clearer names first; match repo density and leave untouched comments alone).
6. The test-durability bullet in `factory/agents/test-writer.md` (slice from `- Tests must be **durable**` to the next top-level `- ` bullet in `## How to work`) is at most 700 UTF-8 bytes and matches every hard rule (future behaviour vs point-in-time migration state; bans on absence of removed code/files/dependencies, file/config presence or shape, and deleted route returning `404`; steady-state behavioural form; skip and report inherently transient scenarios with reason; never skip real functional behaviour).
7. All three prompts place their handoff headings under `## Handoff`, keep every required handoff heading, and keep their closing rule never to claim the gate passed.
8. `factory/CONVENTIONS.md` names "scripts/implementer-parity.test.ts" and the implementer parity guarantee under `## Hardening (N6)` (`Read-only subagents`), and updates the copy notes under `## Test durability` and `## Comment discipline` to state that the writer prompts carry concise copies keeping every hard rule in line with the definition.

### 2. Concrete file edits and preserved workflow anchors

- `factory/agents/implementer.md` and `factory/agents/implementer-opus.md`:
  - Opening paragraph trimmed to: `You build an approved OpenSpec change. Failing tests are waiting for you. Make them pass without reaching past what was asked. Edit source files, report, and stop.`
  - `## What you are given` kept verbatim.
  - `## Answering review findings` copied verbatim from `factory/agents/implementer.md` into `factory/agents/implementer-opus.md` immediately after `## What you are given`.
  - `## How to work` kept verbatim plus the single bullet `- Never decide that the work left is menial, and never ask for a cheaper model.`
  - `## Smallest complete change` kept verbatim.
  - `## Comment discipline` compressed to <= 1,100 UTF-8 bytes keeping every hard rule.
  - `## What happens next`, `## Model`, and `## Why the frontier model` removed.
  - `## Handoff` heading added immediately before `Report a short handoff under exactly these headings:`, preserving all seven handoff bullets verbatim and closing with `Never claim that the green gate passed; the command records the real gate result.`
- `factory/agents/test-writer.md`:
  - Opening paragraph trimmed to: `You write **only tests** for an approved OpenSpec change, before any implementation exists. Write the test files, plus any required interface scaffold, report, and stop.`
  - `## What you are given` kept verbatim.
  - `## How to work` kept with the test-durability bullet compressed to <= 700 UTF-8 bytes, a concise rule that tests must depend on the specified behaviour so they fail on assertions before implementation exists, and the load-error scaffold sentence inside the **Interface scaffold** bullet ("If the command returns a load error, add or complete only the scaffold and change no assertion.").
  - `## Comment discipline` compressed to <= 1,100 UTF-8 bytes keeping every hard rule.
  - `## Characterization mode` and `## A test sent back` kept verbatim.
  - `## What happens next` removed.
  - `## Handoff` heading added immediately before `Report a short handoff under exactly these headings:`, preserving all eight handoff bullets verbatim and closing with the skip-reporting reminder and `Never claim that the red gate passed.`
- `factory/CONVENTIONS.md`:
  - Under `## Test durability` and `## Comment discipline`: update the closing copy-alignment lines to say the subagent prompts carry concise copies keeping every hard rule in line with this definition.
  - Under `## Hardening (N6)` (`Read-only subagents`): add that `factory/agents/implementer.md` and `factory/agents/implementer-opus.md` (cited as "agents/implementer.md" and "agents/implementer-opus.md") share identical prompt bodies and declared tool allowlists, enforced by "scripts/implementer-parity.test.ts".

All edits preserve every existing anchor checked by `factory/scripts/workflow-contracts.test.ts` and `factory/scripts/characterize.test.ts` without touching those test files.

### 3. Test seam selection (Step 5a)

Selected seams (smallest complete proof):
1. **Existing `parseAgent` seam (`factory/scripts/cursor-plugin.ts`) invoked from `factory/scripts/implementer-parity.test.ts` (new)** (covers tasks `1.1`, `1.2`, `1.3`, `1.4`, and the `factory/CONVENTIONS.md` assertion in `1.5`):
   - *Catches*: any body divergence or tool-allowlist divergence between `factory/agents/implementer.md` and `factory/agents/implementer-opus.md`, missing `## Answering review findings` or no-self-downgrade rules, reintroduction of non-behavioral narrative sections or tool-allowlist prose, oversized `## Comment discipline` (> 1,100 bytes) or test-durability (> 700 bytes) sections, dropped hard rules, dropped handoff headings, or missing parity documentation in `factory/CONVENTIONS.md`.
   - *Misses*: semantic quality of model responses when dispatched at runtime (static prompt text verification cannot run live LLM dispatches) and frontmatter `description` wording drift (intentional, since standard and frontier descriptions differ).
2. **Existing pack test seams (`factory/scripts/ste-copies.test.ts`, `factory/scripts/claude-agents.test.ts`, `factory/scripts/cursor-plugin.test.ts`, `factory/scripts/generic-boundary.test.ts`, `factory/scripts/workflow-contracts.test.ts`, `factory/scripts/characterize.test.ts`)** (covers task `1.5`):
   - *Catches*: accidental edits to STE blocks, malformed agent frontmatter, broken Claude Code or Cursor plugin installation, vendor-specific names leaking into the generic boundary, or broken workflow contract anchors.
   - *Misses*: nothing within static pack packaging; live host invocation is outside unit tests.

No controlled fakes or external system boundaries are required because all tests operate on repository files and pure in-memory strings.

## Rejected alternatives

- **Code-generating `implementer-opus.md` from `implementer.md` at build or install time**: Rejected because installers (`install.sh`, `factory/scripts/claude-agents.ts`, `factory/scripts/cursor-plugin.ts`) and tests read agent markdown files directly from git with no build step; adding a generator adds operational burden without catching anything an automated parity test misses.
- **Adding a standalone parity CLI script under factory scripts**: Rejected because no stage skill invokes parity checking at runtime; keeping `implementerParityIssues` in `factory/scripts/implementer-parity.test.ts` (new) reusing `parseAgent` from `factory/scripts/cursor-plugin.ts` matches `factory/scripts/ste-copies.test.ts` and `factory/scripts/surface-parity.test.ts` and avoids unnecessary CLI and documentation surface.
- **Editing other subagent prompts (such as `factory/agents/groom-writer.md` or `factory/agents/holdout-reviewer.md`)**: Rejected because `LOCAL-5` explicitly places all subagent prompts other than `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md` out of scope.
- **Allowing `## Model` / `## Why the frontier model` to remain as a permitted body difference in the parity test**: Rejected because both sections are non-behavioral narrative being removed (moving the single no-self-downgrade rule into `## How to work`), which makes the entire body identical with zero special-case exclusions.

## Risks / Trade-offs

- **[Over-compression drops a behavioural rule]** → Mitigated by asserting every hard rule of `Comment discipline`, `Test durability`, `Answering review findings`, `Smallest complete change`, and all handoff headings in `factory/scripts/implementer-parity.test.ts` (new) alongside `factory/scripts/workflow-contracts.test.ts`.
- **[Byte thresholds for `## Comment discipline` (1,100 bytes) or test durability (700 bytes) are too tight for a future clarification]** → Mitigated by leaving ~150-250 bytes of headroom above the compressed target (~850 bytes and ~500 bytes respectively) while cutting roughly 45% of the original prose.
