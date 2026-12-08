# run-spend-budget Specification

## Purpose
Track what a delivery run can prove it has spent, pause at labelled checkpoints for the operator, and never invent a more precise figure than the host supplied.

## Requirements

### Requirement: A run holds one spend accumulator under the ledger state root

A delivery run SHALL persist exactly one spend record under the ledger's state root for that run. The record SHALL be written only through the durable, generation-checked ledger writer. It SHALL carry `limit`, `unit` (`usd` | `tokens` | `dispatches`), `softFraction` (default `0.5`), `spent`, `source` (`host-cost` | `host-tokens` | `dispatch-estimate` | `mixed`), `dispatchesByTier`, `checkpoints`, and `approvedCeiling`.

#### Scenario: A new run starts with an empty accumulator
- **WHEN** a delivery run begins with budget mode `report` or `enforce` and a valid limit for that mode
- **THEN** a spend record exists under the run's state root with `spent` at zero, `softFraction` at `0.5` when unset, an empty checkpoint list, and `approvedCeiling` equal to the configured limit

#### Scenario: A contended spend write fails closed
- **WHEN** a spend write uses a stale generation
- **THEN** the write fails with the same concurrency conflict the ledger writer uses
- **AND** the previous spend record is unchanged

#### Scenario: A held spend lock fails closed
- **WHEN** a spend write finds the spend lock held by another writer
- **THEN** the write fails with the ledger writer's concurrency conflict and exit code, naming the holder's pid and host when known
- **AND** the previous spend record is unchanged

#### Scenario: Recover clears only a stopped writer's spend lock
- **WHEN** the operator runs `run-spend.ts recover <repo-root> <run-id>`
- **THEN** the lock is removed only when its owner is a stopped process on this host
- **AND** a lock with an active, remote, or unreadable owner is kept

### Requirement: Every worker and worktree dispatch appends usage

Every stage worker and worktree dispatch SHALL append usage into the run spend accumulator by reusing the existing usage capture primitive. Spend capture SHALL run whether or not diagnostic routing profiling is enabled.

#### Scenario: Spend capture ignores profiling mode
- **WHEN** `routingProfiling` is `off` and a stage worker finishes
- **THEN** that worker's usage is still appended to the run spend accumulator

### Requirement: Spend source follows honest precedence and is always labelled

The recorded `source` SHALL follow precedence: host-reported `costUsd`, else host tokens when an optional operator-supplied price table can price them, else a dispatch-count proxy (`count ×` a conservative per-tier estimate). The record and every human-facing spend brief SHALL state which source was used and SHALL NOT present a dispatch estimate as host-billed truth. `spent` SHALL stay in the configured unit: when the unit is `usd` or `tokens`, a dispatch with no figure in that unit SHALL add zero to `spent`, SHALL count as an unmeasured dispatch, and SHALL NOT change `source`.

#### Scenario: Host cost is preferred when present
- **WHEN** a finished worker reports `costUsd`
- **THEN** that amount is added to `spent`
- **AND** the accumulator's `source` is `host-cost` or becomes `mixed` if an earlier entry used a different source

#### Scenario: Missing host signals use a labelled dispatch estimate
- **WHEN** a dispatch finishes with neither host cost nor host tokens and the unit is `dispatches`
- **THEN** the accumulator adds a dispatch-count proxy for that worker's tier
- **AND** the accumulator's `source` is `dispatch-estimate` or `mixed`
- **AND** no dollar figure is presented as host-billed truth

#### Scenario: Unmeasured dispatches stay out of usd and tokens totals
- **WHEN** a dispatch finishes with no figure in the configured `usd` or `tokens` unit
- **THEN** `spent` does not change
- **AND** the dispatch is counted as unmeasured and its entry is labelled as a dispatch count only

### Requirement: An optional adapter usage operation supplies host figures

The adapter contract SHALL allow an optional `usage` operation that returns per-run or per-agent tokens and cost when the host exposes them. When the operation is absent or unavailable, the checkpoint gate SHALL use the dispatch-count proxy and label the source accordingly. Generic core code SHALL NOT name a specific host.

#### Scenario: Adapter usage is available
- **WHEN** the active adapter exposes a usable `usage` operation for a finished agent
- **THEN** the spend accumulator records the returned tokens or cost under `host-tokens` or `host-cost`

#### Scenario: Adapter usage is unavailable
- **WHEN** the active adapter has no usable `usage` operation
- **THEN** the spend accumulator records a dispatch-estimate entry
- **AND** the decision brief states that the figure is an estimate

### Requirement: Budget config validates and defaults to report

Configuration SHALL expose `budgetMode` (`off` | `report` | `enforce`, default `report`), `budgetLimit`, `budgetUnit` (`usd` | `tokens` | `dispatches`), and `budgetSoftFraction` (default `0.5`). `enforce` without a positive `budgetLimit` SHALL fail configuration parsing. Unknown modes or units SHALL fail closed.

#### Scenario: Default mode is report
- **WHEN** no budget settings are supplied
- **THEN** configuration loads with `budgetMode` `report`

#### Scenario: Enforce without a limit is refused
- **WHEN** `budgetMode` is `enforce` and no positive `budgetLimit` is set
- **THEN** configuration parsing fails before workflow dispatch

#### Scenario: Unknown mode fails closed
- **WHEN** `budgetMode` is not `off`, `report`, or `enforce`
- **THEN** configuration parsing fails

### Requirement: Enforce mode pauses at soft and hard ceilings

At each conductor stage boundary the conductor SHALL read the spend accumulator. In `enforce` mode, when `spent` first reaches `softFraction ×` the effective ceiling it SHALL pause once; when `spent` reaches the effective ceiling it SHALL always pause, including in auto. A pause SHALL NOT stop, kill, or discard run artifacts.

#### Scenario: Soft threshold pauses once in enforce
- **WHEN** `budgetMode` is `enforce` and `spent` crosses the soft fraction of the approved ceiling for the first time
- **THEN** the run status becomes `[paused: budget]`
- **AND** a decision brief asks whether to carry on, raise the limit, or stop
- **AND** the turn ends without dispatching further workers

#### Scenario: Soft threshold does not pause again until the ceiling changes
- **WHEN** the operator confirmed continuation after a soft pause and `spent` remains between the soft fraction and the ceiling
- **THEN** the conductor does not pause again for the soft threshold
- **AND** it still pauses if `spent` later reaches the hard ceiling

#### Scenario: Hard ceiling pauses even in auto
- **WHEN** auto is running in `enforce` mode and `spent` reaches the approved ceiling
- **THEN** the run pauses with `[paused: budget]`
- **AND** it does not dispatch the next stage or worktree batch

### Requirement: Enforce mode fails closed on unmeasured usd and tokens spend

In `enforce` mode with unit `usd` or `tokens`, the stage-boundary check and the pre-fan-out check SHALL NOT continue while an unmeasured dispatch that the operator has not confirmed exists. The pre-fan-out check SHALL also not continue for a non-empty batch when host usage is unavailable and the operator has never confirmed unmeasured dispatches. Each SHALL pause with `[paused: budget]` and a brief that names the unconfirmed count and offers only these choices: continue with `run-spend.ts confirm <repo-root> <run-id>`, or stop. `confirm` SHALL accept every unmeasured dispatch recorded so far, and a later unmeasured dispatch SHALL pause again. A repeated check SHALL NOT append a duplicate unmeasured checkpoint when no entry was added. In `report` mode the brief SHALL name the unmeasured count and continue.

#### Scenario: Enforce with unmeasured usd dispatches pauses
- **WHEN** `budgetMode` is `enforce`, the unit is `usd`, and one dispatch has no measured usd figure
- **THEN** the check pauses with `[paused: budget]`
- **AND** the brief states that a usd budget cannot be enforced without host usage

#### Scenario: Confirm clears an unmeasured pause until the next one
- **WHEN** the operator runs `confirm` after an unmeasured pause
- **THEN** the next check continues
- **AND** a later unmeasured dispatch pauses the next check again

#### Scenario: Report with unmeasured dispatches continues
- **WHEN** `budgetMode` is `report` and unmeasured dispatches exist
- **THEN** the brief names the unmeasured count
- **AND** the conductor continues

### Requirement: A budget pause uses the existing decision path

A budget pause SHALL write `[paused: budget]`, append an Approvals-style ledger entry, emit a human decision brief in the choose phase that states the labelled source, and end the turn via the async-answers pattern.

#### Scenario: Pause emits a choose-phase brief and ends the turn
- **WHEN** enforce mode pauses for budget
- **THEN** the operator sees a choose-phase decision brief with no recommendation yet
- **AND** the turn ends so an asynchronous reply can resume from the ledger

### Requirement: Report and off modes do not pause for budget

In `report` mode the conductor SHALL print labelled spend at each checkpoint and continue. In `off` mode it SHALL skip spend gating.

#### Scenario: Report mode never pauses for budget
- **WHEN** `budgetMode` is `report` and `spent` exceeds both the soft fraction and the configured limit
- **THEN** the conductor prints labelled spend at the checkpoint
- **AND** it does not write `[paused: budget]`

#### Scenario: Off mode skips spend checks
- **WHEN** `budgetMode` is `off`
- **THEN** the conductor neither accumulates spend for gating nor pauses for budget

### Requirement: Pre-fan-out estimates the batch before spending

Before a worktree or stage fan-out in `enforce` mode with unit `dispatches`, the conductor SHALL estimate the batch cost as dispatch count times the conservative per-tier estimate. When `spent` plus that estimate would cross the approved ceiling, it SHALL pause with `[paused: budget]` before dispatching any agent in that batch. For unit `usd` or `tokens` it SHALL NOT add a dispatch estimate to `spent` or compare one with the ceiling.

#### Scenario: A large fan-out pauses before launch
- **WHEN** eighteen workers would be dispatched and `spent` plus the batch estimate would exceed the approved ceiling
- **THEN** no worker in that batch is dispatched
- **AND** the run pauses with `[paused: budget]` and a decision brief that names the would-be batch size and labelled estimate

#### Scenario: A batch that fits proceeds
- **WHEN** the batch estimate keeps `spent` under the approved ceiling
- **THEN** the batch dispatches
- **AND** each finished worker still appends usage afterward

### Requirement: An operator reply resumes from the ledger

After a budget pause, the operator's reply SHALL be recorded as an Approval that either raises `approvedCeiling` or confirms continuation to the next checkpoint, or stops the run when the operator chooses stop. Resume SHALL continue from ledger artifacts; it SHALL NOT restart the run from scratch or treat the pause as `[stopped: ...]`.

#### Scenario: Raising the ceiling resumes
- **WHEN** the operator replies to raise the limit after `[paused: budget]`
- **THEN** an Approvals line records that raise
- **AND** `approvedCeiling` becomes the new value
- **AND** the conductor resumes from the ledger at the next legal step

#### Scenario: Confirming continuation resumes without raising
- **WHEN** the operator confirms continuation after a soft pause without raising the limit
- **THEN** an Approvals line records the confirmation
- **AND** the soft pause does not fire again until a later ceiling change
- **AND** the hard ceiling still applies

#### Scenario: Choosing stop is terminal
- **WHEN** the operator chooses stop at a budget decision brief
- **THEN** the run records a terminal stop with a budget reason
- **AND** auto does not retry that key for budget alone

### Requirement: A dry-run prints an up-front spend estimate

A delivery plan or dry-run SHALL, from the run contract (epic size × stages × level fan-out), print the expected worker count and an estimated spend range before any dispatch. The estimate SHALL state that it is a dispatch-based range unless host prices were supplied, and SHALL NOT present the range as a billed total.

#### Scenario: Dry-run before dispatch
- **WHEN** the operator runs the delivery plan or dry-run for a frozen run contract at a named level
- **THEN** the output names expected worker count and a labelled spend range
- **AND** no stage worker or worktree agent has been dispatched yet

#### Scenario: Estimate names its basis
- **WHEN** the dry-run has no operator price table
- **THEN** the printed range is labelled as a dispatch estimate
- **AND** it does not claim host-billed dollars
