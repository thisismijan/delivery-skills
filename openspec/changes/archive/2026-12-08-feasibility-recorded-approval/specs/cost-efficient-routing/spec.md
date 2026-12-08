## ADDED Requirements

### Requirement: A recorded approach confirmation SHALL let named safety-sensitive work proceed through feasibility

When `ticket-feasibility.ts` finds a sensitive term in What to build or Acceptance criteria and is given an Approvals file holding an approach confirmation for the work item's own key, it SHALL write a `yes` feasibility verdict at `high` complexity, SHALL NOT dispatch the feasibility-analyst, and SHALL set the approach sketch to the confirmed approach. An approach confirmation is a line in an Approvals section of the form `- <yyyy-mm-ddThh:mm:ssZ> <KEY> — <what was approved> — <who> — "<operator's words>"`, where the time is accepted by `isLedgerTime`, the scope is exactly the work-item key, the approved text contains the phrase `approach confirmed` (`APPROACH_CONFIRMED_PHRASE` in `factory/scripts/feasibility-approval.ts`, matched without regard to case), and the who and the quoted words are not blank. A line for another key, a line scoped to a run, `continuous-delivery: yes`, and a plan approval SHALL NOT count. With no such line, or with no Approvals file, the verdict SHALL be exactly the `needs_human` verdict written today. The sensitive-term patterns SHALL NOT change.

#### Scenario: A confirmation for the key lets the ticket proceed
- **GIVEN** a ticket MDF-6993 whose What to build names OIDC
- **AND** an Approvals line `- 2026-12-01T16:09:10Z MDF-6993 — sign-in approach confirmed as proposed in the draft escalation note draft-mdf-6993: authorization code with PKCE, loopback redirect, endpoints from OIDC discovery on the published issuer, fake identity provider for tests — Sheikh Ahmed (operator) — "Confirm the sign-in approach as proposed for MDF-6993"`
- **WHEN** feasibility is checked and routed
- **THEN** no feasibility-analyst is dispatched
- **AND** the route is `proceed` with complexity `high`
- **AND** the approach sketch carries the confirmed approach

#### Scenario: No confirmation still escalates
- **GIVEN** the same ticket and an Approvals section with no line for MDF-6993
- **WHEN** feasibility is checked and routed
- **THEN** the verdict equals the `needs_human` verdict written with no Approvals file
- **AND** the route is `escalate`

#### Scenario: A confirmation for another key still escalates
- **GIVEN** the same ticket and an `approach confirmed` line scoped to MDF-6994
- **WHEN** feasibility is checked and routed
- **THEN** the route is `escalate` exactly as with no Approvals file

#### Scenario: Run-wide approvals do not count
- **GIVEN** Approvals lines for `continuous-delivery: yes`, a plan approval, and a run-scoped line that mentions MDF-6993
- **WHEN** feasibility is checked
- **THEN** the verdict is `needs_human`

### Requirement: An isolated worker SHALL get an approach confirmation only from the coordinator

When `DELIVERY_WORKER_JOURNAL` is set, `ticket-feasibility.ts` SHALL refuse, with a non-zero exit, an Approvals file that is the run ledger beside the worker's journal or the journal itself, and `feasibility-approval.ts extract` SHALL refuse to run. The coordinator SHALL run `feasibility-approval.ts extract <run-ledger> <KEY>` to write `<state-root>/workers/<run-id>/<KEY>.approvals.md` holding only that key's confirmation lines, copied exactly, and SHALL name that file in the worker's brief. A worker SHALL NOT write an approach confirmation; when feasibility escalates it reports the stop, and the coordinator records the operator's words in the run ledger.

#### Scenario: The extract carries only the key's confirmations
- **GIVEN** a run ledger with an MDF-6993 confirmation, an MDF-6994 confirmation, and a plan approval
- **WHEN** the coordinator runs `feasibility-approval.ts extract` for MDF-6993
- **THEN** the output is an Approvals section holding only the MDF-6993 line, unchanged

#### Scenario: A worker cannot pass the run ledger
- **GIVEN** `DELIVERY_WORKER_JOURNAL` names `<state-root>/workers/<run-id>/MDF-6993.md`
- **WHEN** `ticket-feasibility.ts` is given `<state-root>/runs/<run-id>.md` as the Approvals file
- **THEN** it exits non-zero without writing a verdict

#### Scenario: A worker passes the coordinator's file
- **GIVEN** `DELIVERY_WORKER_JOURNAL` is set and the brief names `<state-root>/workers/<run-id>/MDF-6993.approvals.md`
- **WHEN** `ticket-feasibility.ts` is given that file
- **THEN** the confirmation in it is read and the verdict is `yes` at `high` complexity
