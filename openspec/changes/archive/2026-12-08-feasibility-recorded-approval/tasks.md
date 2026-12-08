## 1. Tests first

- [x] 1.1 Test: a confirmation for the key proceeds at high complexity with the confirmed approach (`factory/scripts/ticket-feasibility.test.ts`)
- [x] 1.2 Test: no confirmation, a confirmation for another key, and run-wide approvals still escalate exactly as today (`factory/scripts/ticket-feasibility.test.ts`)
- [x] 1.3 Test: the line reader, the extract, and the worker refusals (`factory/scripts/feasibility-approval.test.ts`)

## 2. Implementation

- [x] 2.1 Read approach confirmations and refuse shared sources for a worker (`factory/scripts/feasibility-approval.ts`)
- [x] 2.2 Accept an optional Approvals file in the scripted feasibility check (`factory/scripts/ticket-feasibility.ts`)
- [x] 2.3 Document the record and pass paths (`skills/draft/SKILL.md`, `skills/draft/reference/bounced-tickets.md`, `skills/delivery/workflows/delivery-ledger.md`, `docs/reference.md`)
