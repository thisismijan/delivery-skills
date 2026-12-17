## 1. Tests

- [x] 1.1 Prove Operator invokes `/delivery monitor` without prior repository init.
- [x] 1.2 Prove Operator supplies a valid custom port.
- [x] 1.3 Prove Operator supplies an invalid port or non-loopback host flag.
- [x] 1.4 Prove Generic boundary and skill size checks pass after adding monitor routing.

## 2. Implementation

- [x] 2.1 Register `monitor` routing and port validation in `factory/scripts/next-action.ts`, `skills/delivery/SKILL.md`, `skills/delivery/reference/entries.md`, and `skills/delivery/reference/help.md`.
- [x] 2.2 Document `/delivery monitor` and its providers in `README.md`, `docs/getting-started.md`, `docs/workflow.md`, and `docs/reference.md`.
- [x] 2.3 Fold `openspec/changes/local-1-*` through `local-7-*` into `openspec/specs/agent-session-monitor/spec.md` and move them to `openspec/changes/archive/`.
