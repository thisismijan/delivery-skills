# work-item-operations

## Purpose

Provides deterministic, provider-neutral work-item operations that delivery
can execute against local files or verified remote adapters.
## Requirements
### Requirement: Selected providers expose normalized operations
The system SHALL expose list, read, create, dependency-link, note, board
statuses, and status transition operations through one normalized
interface and SHALL return provider identity with every result.

#### Scenario: Operation succeeds
- **WHEN** the selected provider completes a supported operation
- **THEN** delivery receives a validated normalized result independent of provider-specific fields

#### Scenario: Operation is unsupported
- **WHEN** the selected provider does not implement the requested operation
- **THEN** delivery stops with an exact provider setup remedy and preserves completed artifacts

#### Scenario: Board statuses are read
- **WHEN** delivery reads board statuses for a ticket
- **THEN** it receives the settable columns in board order and the ticket's current column

### Requirement: Local files implement the complete interface
The local-files provider SHALL allocate stable references and support
idempotent list, read, create, dependency-link, and note operations without a
network service.

#### Scenario: Approved item is created
- **WHEN** delivery submits an approved draft without a reference
- **THEN** the provider allocates the next collision-free local reference and persists a readable item

#### Scenario: Audit note is repeated
- **WHEN** the same audit id and note body are submitted more than once
- **THEN** exactly one note remains on the item

### Requirement: Remote adapters use an executable protocol
A remote provider SHALL advertise an executable invocation that accepts a
named operation and JSON input and returns one validated JSON result.

#### Scenario: Adapter returns malformed output
- **WHEN** an executable adapter exits successfully but returns malformed or invalid JSON
- **THEN** delivery treats the operation as failed and does not invent a result

#### Scenario: Adapter process fails
- **WHEN** the executable adapter exits non-zero
- **THEN** delivery reports a sanitised provider failure without exposing credentials

### Requirement: Mutating work-item operations remain approval bounded
Create, dependency-link, and transition operations SHALL require explicit
approved input. A transition SHALL also require a confirmed board map
that names the target column, and SHALL fail when the ticket does not
land in that column. The interface SHALL NOT expose close, reopen, or
delete operations.

#### Scenario: Unapproved create
- **WHEN** a caller requests creation without approved plan evidence
- **THEN** the operation is refused before any local or remote provider runs

#### Scenario: Transition outside the board map
- **WHEN** a caller requests a transition to a column the confirmed map does not name
- **THEN** the operation is refused before any local or remote provider runs

#### Scenario: Status transition requested
- **WHEN** delivery would need to change work-item status
- **THEN** it moves the ticket only forward, to a column the confirmed board map names, through the board sync
- **AND** it leaves closing, reopening, deleting, and backwards moves to the human operator

### Requirement: Created work items are placed and report their placement

A create input SHALL accept an optional `parent` reference. A normalized work
item SHALL report `assignee`, `sprint`, and `parent` when the provider knows
them, and SHALL omit each one the item was not placed by. Local files SHALL
record the parent. Create SHALL use the selected provider's executable adapter
whenever one is ready, even when session tools map create, because session
tools create bare items.

#### Scenario: Local item under a group

- **WHEN** a local-files create names a parent
- **THEN** the stored item reports that parent, a replay without a parent returns it, and a replay naming another parent is refused as conflicting content

#### Scenario: Adapter and session tools both available

- **GIVEN** the selected provider has a ready executable adapter and recorded session tools that map create
- **WHEN** a create is planned or run
- **THEN** it goes through the adapter, while reads still go through the session tools

#### Scenario: No adapter

- **GIVEN** only session tools serve the selected provider
- **WHEN** a create is planned
- **THEN** it goes through the session tools and passes the parent

### Requirement: Epic-to-backlog reports where each created item landed

When the run started from a work-item group, epic-to-backlog SHALL pass that
group as each item's `parent`. Its brief SHALL show each created item's
assignee, sprint, and parent, and SHALL name every item that came back without
the requested parent, without an assignee while assignment is on, or without a
sprint while the repository records a board, sprint, or milestone. It SHALL
NOT edit an item to place it.

#### Scenario: Unplaced item

- **GIVEN** a created item comes back with no sprint while the repository records a board
- **WHEN** the brief is shown
- **THEN** it names that item so the operator can place it, and nothing edits the item

### Requirement: Setup asks where created items land

Setup SHALL show the operator the provider's placement settings and SHALL
record only the values the operator chooses. It SHALL NOT pick a placement
setting for them.

#### Scenario: Operator keeps the defaults

- **WHEN** the operator keeps the default placement
- **THEN** setup records no placement setting

### Requirement: Work-item provider CLI defaults repository root and runtime manifest when omitted

`factory/scripts/work-item-provider.ts` SHALL accept both the short CLI form (`<operation> [input.json]` and `plan <operation> [input.json]`) and the explicit positional CLI form (`<operation> <repository-root> <runtime-manifest> [input.json]` and `plan <operation> <repository-root> <runtime-manifest> [input.json]`). For `list`, `input.json` SHALL remain optional in both forms (0 or 1 trailing argument for short form; 2 or 3 trailing arguments for explicit form). For all other operations (`read`, `create`, `link`, `note`, `statuses`, `transition`), direct calls SHALL require `input.json` (1 trailing argument for short form; 3 trailing arguments for explicit form). When `<repository-root>` and `<runtime-manifest>` are omitted, the CLI SHALL resolve `<repository-root>` from the current git repository and `<runtime-manifest>` from `FACTORY_ROOT`, then `DELIVERY_FACTORY_ROOT`, then the script root, failing closed outside a git repository, when the resolved manifest is missing or invalid, or on invalid argument counts.

#### Scenario: Short work-item command resolves repository root and manifest automatically

- **GIVEN** a caller is inside a target git repository with a confirmed `local-files` provider and `FACTORY_ROOT` pointing at a valid `runtime-manifest.json`
- **WHEN** `work-item-provider.ts list`, `work-item-provider.ts read <input.json>`, or `work-item-provider.ts plan read <input.json>` runs
- **THEN** it resolves both paths automatically and returns the same validated JSON result as the explicit positional call

#### Scenario: Explicit positional arguments remain backwards-compatible

- **GIVEN** a caller supplies `<repository-root>` and `<runtime-manifest>` explicitly on `work-item-provider.ts`
- **WHEN** `work-item-provider.ts list <repository-root> <runtime-manifest>` or `work-item-provider.ts <operation> <repository-root> <runtime-manifest> <input.json>` runs
- **THEN** it uses the explicit paths unchanged and preserves all existing work-item provider behavior

#### Scenario: Missing git repository, missing manifest, or partial argument count fails closed

- **WHEN** a caller invokes `work-item-provider.ts` in short form outside a git repository, with `FACTORY_ROOT` pointing at a missing manifest, or with a partial two-argument direct call such as `read <repository-root> <input.json>`
- **THEN** the command exits non-zero without mutating work items or invoking an adapter (exit 2 on invalid argument count, exit 1 on missing git repository or manifest)

