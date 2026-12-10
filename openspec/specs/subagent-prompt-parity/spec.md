# subagent-prompt-parity Specification

## Purpose
TBD - created by archiving change local-5-keep-frontier-and-standard-implementer-prompts. Update Purpose after archive.
## Requirements
### Requirement: Standard and frontier implementer prompts stay in parity

The standard implementer prompt (`factory/agents/implementer.md`) and the frontier implementer prompt (`factory/agents/implementer-opus.md`) SHALL share byte-for-byte identical prompt bodies (all markdown content after frontmatter) and identical declared `tools:` allowlists (`Read, Write, Edit, Grep, Glob`). Only the frontmatter `name`, `description`, and `model` fields SHALL differ between them. Both prompts SHALL include the `## Answering review findings` section immediately after `## What you are given` and before `## How to work`, requiring delta-spec updates when a finding needs undefined behaviour and public-interface-only tests. Both prompts SHALL keep the behavioural rule never to decide that remaining work is menial or ask for a cheaper model inside `## How to work`. An automated test in `factory/scripts/implementer-parity.test.ts` SHALL fail whenever their shared body instructions or tool allowlists diverge.

#### Scenario: Both implementer prompts carry review-findings rules and identical bodies

- **WHEN** the pack test suite inspects `factory/agents/implementer.md` and `factory/agents/implementer-opus.md`
- **THEN** both prompts contain `## Answering review findings` with the delta-spec scenario rule and the public-interface-only test rule
- **AND** both prompts keep the rule never to decide remaining work is menial or ask for a cheaper model inside `## How to work`
- **AND** their parsed prompt bodies and declared tool allowlists are equal

#### Scenario: Shared instructions or tool allowlists diverge between implementer prompts

- **WHEN** `implementerParityIssues(standardText, frontierText)` evaluates a standard and frontier implementer prompt pair whose bodies differ or whose declared tool allowlists differ
- **THEN** it returns a non-empty list of parity issues describing the divergence
- **AND** changing only the `name`, `description`, or `model` frontmatter fields returns an empty list

### Requirement: Implementer and test-writer prompts omit non-behavioral narrative

`factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md` SHALL NOT contain the non-behavioral narrative sections `## What happens next`, `## Model`, or `## Why the frontier model`, and SHALL NOT restate the frontmatter tool allowlist in prose (listing the tool names with "The tools you hold", explaining that `Bash` or MCP tools are absent, or narrating that `/execute` runs the gate and performs git and tracker actions). Each prompt SHALL keep its concise action line in the opening paragraph and its final rule never to claim the gate passed. In `factory/agents/test-writer.md`, the two behavioural red-gate rules (outside characterization mode, write tests that fail on assertions before implementation exists, and on a load error add or complete only the scaffold without changing assertions) SHALL live inside `## How to work`.

#### Scenario: Non-behavioral narrative sections and tool-allowlist prose are absent from writer subagent prompts

- **WHEN** the pack test suite inspects `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md`
- **THEN** none of the prompts contains `## What happens next`, `## Model`, `## Why the frontier model`, "The tools you hold", "no `Bash`", "no MCP tools", or prose explaining that `/execute` performs git and tracker actions
- **AND** `factory/agents/test-writer.md` keeps the failing-assertion and load-error scaffold rules inside `## How to work`

### Requirement: Compressed rubrics keep every hard rule and required handoff heading

In `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md`, the `## Comment discipline` section (measured in UTF-8 bytes from `## Comment discipline` up to the next `## ` heading, `## Handoff` on implementers and `## Characterization mode` on `test-writer.md`) SHALL be at most 1,100 bytes and SHALL preserve every hard rule:
- default of no comment unless needed;
- 1 to 2 line hard limit on the line it is about, never a block longer than the code, and never a file-top header;
- bans on comments that repeat code or test names, text copied or paraphrased from the spec, design, or contract (at most one line naming the spec file), and history or edit narration (ticket keys, task/MR/review-comment ids);
- commenting only non-obvious why while preferring clearer names or helpers first;
- keeping exported API doc comments where the repository uses them (for implementers), matching repository density, and never removing or rewriting existing comments in untouched code.

In `factory/agents/test-writer.md`, the test-durability bullet under `## How to work` (measured in UTF-8 bytes from `- Tests must be **durable**` up to the next top-level `- ` bullet) SHALL be at most 700 bytes and SHALL preserve every hard rule:
- guard future behaviour rather than a point-in-time migration state;
- never assert absence of removed code, files, or dependencies, file or config presence/shape, or a deleted route returning `404`;
- test the steady-state behavioural form when one exists, skip and report inherently transient scenarios with a reason, and never skip real functional behaviour.

All three prompts SHALL place their handoff checklist under `## Handoff` and preserve every required handoff heading and workflow anchor (`## Smallest complete change` and seven handoff headings on implementers; `## Characterization mode`, `## A test sent back`, and eight handoff headings on `test-writer.md`).

#### Scenario: Comment discipline and test durability rubrics are concise and preserve all hard rules

- **WHEN** the pack test suite inspects `factory/agents/implementer.md`, `factory/agents/implementer-opus.md`, and `factory/agents/test-writer.md`
- **THEN** each `## Comment discipline` section is at most 1,100 UTF-8 bytes and matches every hard rule
- **AND** the test-durability bullet in `factory/agents/test-writer.md` is at most 700 UTF-8 bytes and matches every hard rule
- **AND** all required handoff headings under `## Handoff`, `## Smallest complete change`, `## Characterization mode`, and `## A test sent back` remain intact

### Requirement: Conventions document implementer parity and preserve STE, installer, and boundary invariants

`factory/CONVENTIONS.md` SHALL document under `## Hardening (N6)` (`Read-only subagents`) that `factory/agents/implementer.md` and `factory/agents/implementer-opus.md` share identical prompt bodies and declared tool allowlists enforced by "scripts/implementer-parity.test.ts" (the repo file `factory/scripts/implementer-parity.test.ts`), and SHALL note under `## Test durability` and `## Comment discipline` that the writer subagent prompts carry concise copies keeping every hard rule aligned with those definitions. Changes to subagent prompts SHALL NOT alter the compact ASD-STE100 block in the six prompts that carry it, SHALL NOT alter any subagent `tools:` allowlist, and SHALL keep the STE copy check, Claude Code and Cursor plugin agent installer checks, and vendor-neutral generic boundary checks passing.

#### Scenario: Conventions, STE copies, installers, and vendor-neutral boundary remain valid

- **WHEN** the full pack test suite runs (`factory/scripts/ste-copies.test.ts`, `factory/scripts/claude-agents.test.ts`, `factory/scripts/cursor-plugin.test.ts`, `factory/scripts/generic-boundary.test.ts`, `factory/scripts/workflow-contracts.test.ts`, and `factory/scripts/implementer-parity.test.ts`)
- **THEN** `factory/CONVENTIONS.md` names "scripts/implementer-parity.test.ts" and the implementer parity guarantee, and notes concise rubric copies under `## Test durability` and `## Comment discipline`
- **AND** all six STE-bearing prompts match `factory/reference/ste100.md` word for word
- **AND** all agent installer tests and vendor-neutral boundary tests pass

