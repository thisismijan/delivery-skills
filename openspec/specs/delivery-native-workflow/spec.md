# delivery-native-workflow

## Purpose

Defines the delivery lifecycle as a self-contained protocol whose terminology and artifacts do not depend on the framework from which it originated.
## Requirements
### Requirement: Delivery stages are self-contained
Each delivery stage SHALL define its own inputs, outputs, gates, and handoff artifacts using delivery-native terms.

#### Scenario: Stage is invoked on a new host
- **WHEN** a runtime invokes a delivery stage
- **THEN** the stage can be understood without documentation from another framework or product

### Requirement: Stage invocation is descriptor driven
The conductor SHALL invoke stages through runtime descriptors rather than product-specific slash commands or native command names.

#### Scenario: Runtime maps a stage to a native action
- **WHEN** the manifest declares an invocation for a stage
- **THEN** the conductor passes the normalized stage input to that invocation

### Requirement: Core artifacts are portable files
Run ledgers, plans, gate evidence, review evidence, routing observations, and recovery records SHALL use documented file schemas under the target repository.

#### Scenario: Conversation moves to another runtime
- **WHEN** a run resumes on a different conforming host
- **THEN** the new host reconstructs the lifecycle state from repository artifacts

### Requirement: Optional integrations do not change lifecycle safety
The absence or replacement of a forge, tracker, or review provider MUST NOT weaken approval gates, deterministic test gates, durable writes, or fail-closed transitions.

#### Scenario: Tracker provider is absent
- **WHEN** delivery runs without a tracker provider
- **THEN** it can use local work items while preserving the same lifecycle gates

#### Scenario: Forge provider is absent
- **WHEN** a stage requires a merge-request operation and no forge provider exists
- **THEN** delivery stops at that boundary and preserves the work already completed

### Requirement: Generic documentation makes bounded portability claims
The core documentation SHALL state the capability prerequisites for operation and MUST NOT claim support for hosts that cannot satisfy them.

#### Scenario: Host lacks subprocess execution
- **WHEN** an operator evaluates installation on a host without subprocess support
- **THEN** the documentation identifies which deterministic gates cannot run there

### Requirement: The conductor loads verb-specific detail on demand

The delivery conductor SHALL keep setup, the human decision brief, the command
cheat-sheet, and its own ledger writes in bundled files, and SHALL name for
each when to read it. Moving them SHALL NOT change any rule, and the conductor
SHALL stay within its lowered size ceiling.

#### Scenario: Help

- **GIVEN** `/delivery help`
- **WHEN** the conductor answers
- **THEN** it shows the cheat-sheet from `reference/help.md`

#### Scenario: An escalated choice

- **GIVEN** a choice the operator must make
- **WHEN** the conductor escalates it
- **THEN** it follows `reference/decision-brief.md`, giving options and trade-offs before any recommendation

### Requirement: Execute loads rarely used detail on demand

`/execute` SHALL read the routing-profiling procedure only when
`routingProfiling` is exactly `always`, and SHALL keep the mechanical-edit unit
list and the fast-model promotion rules in reference files it names. It SHALL
still never dispatch a catalogue fast model that is not live. No gate SHALL
change.

#### Scenario: Profiling off

- **GIVEN** `routingProfiling` is `off`
- **WHEN** execute dispatches the implementer and the holdout reviewer
- **THEN** it does not read `factory/reference/routing-profiling.md`

#### Scenario: Profiling always

- **GIVEN** `routingProfiling` is `always`
- **WHEN** execute reaches the implementer
- **THEN** it follows the Implementation section of `factory/reference/routing-profiling.md`

### Requirement: The operator can walk through a change before merging it

`/delivery walkthrough <iid>` SHALL ask the operator between three and five
questions about the change at its pinned head, one per message, each grounded
in a file it cites. It SHALL NOT give an answer before the operator answers,
except when they ask to be told. A wrong or vague answer SHALL get a narrower
question, and after two of those an explanation and one re-ask from another
angle.

#### Scenario: Wrong answer

- **WHEN** the operator answers a question wrongly
- **THEN** the next message asks a narrower question that exposes the contradiction, and gives no answer

### Requirement: A walkthrough is recorded and never a gate

The walkthrough SHALL record each question's topic, cited file, kind, outcome,
and hints under `.review/mr-<ref>/<head>/walkthrough.json`, and SHALL write
nothing else. Release readiness SHALL show that record's summary for the same
head, or suggest the walkthrough when none exists, and SHALL NOT change GO or
NO-GO because of it.

#### Scenario: Nothing explained

- **GIVEN** a walkthrough where the operator explained no question
- **WHEN** release readiness writes its brief
- **THEN** it lists those topics as worth reading before merging and keeps the verdict it reached without them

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

### Requirement: Conditional auto, ledger, and conductor procedures load from bundled references on demand

`skills/delivery/workflows/auto.md` SHALL keep `## Start`, `## The loop`, and
`## Error recovery` inline and passing `factory/scripts/skill-quality.ts`, and
SHALL move multi-key fan-out, sandbox execution, idle/finished worker
reconciliation, worktree close, and sampled failure retros into
`skills/delivery/reference/auto-fan-out.md`, and land gating plus branch
conflict updates into `skills/delivery/reference/auto-land-and-conflicts.md`,
leaving concise on-demand pointers in `skills/delivery/workflows/auto.md`.
`skills/delivery/workflows/delivery-ledger.md` SHALL keep `## Location and
identity`, `## Format`, `## Verdict kinds`, `## Write rules`, `## Status tags`,
and `## Writes the conductor owns` inline, and SHALL move parallel worker
journal details, rare approval templates (needs-validation acknowledgement,
sensitive-ticket approach confirmation, and improvement approval), and the
verdict-freshness `git patch-id --stable` procedure into
`skills/delivery/reference/ledger-extensions.md`, leaving concise on-demand
pointers in `skills/delivery/workflows/delivery-ledger.md`.
`skills/delivery/SKILL.md` SHALL move the budget checkpoint, ceiling-pause
(`[paused: budget]`), `preflight-batch`, spend recording, and approval-resume
procedures out of `## Stage boundaries` into
`skills/delivery/reference/budget-gate.md`, leaving a concise pointer in
`skills/delivery/SKILL.md`, and `factory/skill-size-ceilings.json` SHALL record
the lowered byte ceiling matching `skills/delivery/SKILL.md`'s post-extraction
size. Every trajectory fixture under `factory/scripts/trajectory-fixtures/`
SHALL name the workflow or bundled reference files that contain its mandated
script invocations so `workflowMismatches` reports zero mismatches.

#### Scenario: Standard single-ticket auto workflow keeps core loop inline and points to on-demand references

- **GIVEN** a standard single-ticket delivery run starts without multi-key fan-out, landing, or merge conflicts
- **WHEN** `skills/delivery/workflows/auto.md`, `skills/delivery/reference/auto-fan-out.md`, and `skills/delivery/reference/auto-land-and-conflicts.md` are inspected and `factory/scripts/skill-quality.ts` runs
- **THEN** `skills/delivery/workflows/auto.md` retains `## Start`, `## The loop`, and `## Error recovery` inline with zero skill-quality issues, points to `reference/auto-fan-out.md` and `reference/auto-land-and-conflicts.md`, and does not inline the multi-key fan-out, sandbox, idle reconciliation, land, conflict update, or journal-sampling command blocks, while those full procedures and script invocations live intact in `skills/delivery/reference/auto-fan-out.md` and `skills/delivery/reference/auto-land-and-conflicts.md`

#### Scenario: Standard ledger workflow keeps core specification inline and points to ledger extensions

- **GIVEN** a standard delivery run opens `skills/delivery/workflows/delivery-ledger.md`
- **WHEN** `skills/delivery/workflows/delivery-ledger.md` and `skills/delivery/reference/ledger-extensions.md` are inspected
- **THEN** `skills/delivery/workflows/delivery-ledger.md` retains `## Format`, `## Verdict kinds`, `## Status tags`, and `## Writes the conductor owns` inline, points to `reference/ledger-extensions.md` for parallel worker journals, rare approval templates, and verdict-freshness patch-id computation, and does not inline the `git patch-id --stable` snippet or detailed parallel worker reconciliation prose, while `skills/delivery/reference/ledger-extensions.md` holds those complete procedures and templates

#### Scenario: Conductor loads budget-pause and batch-preflight procedures on demand with updated ceiling and passing trajectories

- **GIVEN** a delivery run does not hit a budget pause when loading `skills/delivery/SKILL.md`
- **WHEN** `skills/delivery/SKILL.md`, `skills/delivery/reference/budget-gate.md`, `factory/skill-size-ceilings.json`, and `factory/scripts/trajectory-check.ts` are verified
- **THEN** `skills/delivery/SKILL.md` points `## Stage boundaries` to `reference/budget-gate.md` without inlining `run-spend.ts` checkpoint, pause, or `preflight-batch` blocks, `skills/delivery/reference/budget-gate.md` contains the complete budget gate, pause, preflight-batch, spend-recording, and resume procedures, all trajectory fixtures pass with zero `workflowMismatches`, and `factory/skill-size-ceilings.json` records `skills/delivery/SKILL.md`'s exact lowered byte size

