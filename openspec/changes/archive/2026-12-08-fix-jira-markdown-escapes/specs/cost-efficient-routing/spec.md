## ADDED Requirements

### Requirement: The structural ticket check SHALL accept any markdown bullet marker on a checkbox line

`verify-ticket.ts` SHALL count an acceptance-criteria line that starts with `-`, `*` or `+`, a space, and `[ ]`, `[x]` or `[X]` as a checkbox criterion, since those markers mean the same in markdown and a tracker may render one as another.

#### Scenario: Star and plus checkboxes count
- **WHEN** the Acceptance criteria section holds `* [ ] Given ..., When ..., Then ...` and `+ [x] Given ..., When ..., Then ...`
- **THEN** both count as criteria and the ticket passes the structural check
