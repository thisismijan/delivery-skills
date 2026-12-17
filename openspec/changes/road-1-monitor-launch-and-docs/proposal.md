# Proposal: First-class `/delivery monitor` command, documentation, and LOCAL-1..7 spec archive

## Why

The repository already ships a complete, tested localhost agent monitor (`factory/scripts/monitor-server.ts`, `monitor-ui.ts`, and six session providers spanning Delivery workers, Cursor Cloud, Claude Code, Codex CLI, Cursor CLI, and Cursor IDE), yet operators have no way to discover or launch it through `/delivery`: it is absent from `skills/delivery/SKILL.md`, `/delivery help`, `README.md`, and `docs/`, and the seven completed `openspec/changes/local-1`..`local-7` change directories remain unarchived. Surfacing `/delivery monitor` as a first-class read-only entry turns an invisible capability into an immediate differentiator.

## What Changes

- Add a `^monitor(\s+--port\s+\d+)?$` entry to `skills/delivery/SKILL.md` (Phase 0 entry detection) and `factory/scripts/next-action.ts` that prints the exact loopback command or starts `scripts/monitor-server.ts` bound strictly to `127.0.0.1` without mutating run ledgers.
- Add `/delivery monitor [--port <port>]` to `skills/delivery/reference/help.md` and `skills/delivery/reference/entries.md`.
- Document the localhost monitor and its six session providers in `README.md`, `docs/getting-started.md`, `docs/workflow.md`, and `docs/reference.md`, respecting the generic boundary on `skills/` and `factory/`.
- Archive the seven already-shipped `openspec/changes/local-1`..`local-7` change folders into `openspec/changes/archive/` and fold their delta specs into `openspec/specs/agent-session-monitor/spec.md`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `agent-session-monitor`: Add `/delivery monitor` conductor entry routing, help-sheet documentation, and archived canonical spec.
- `delivery-native-workflow`: Recognize `monitor` as a read-only conductor verb that does not require `mutation.guard` or a work-item provider selection.

## Impact

- Touches `skills/delivery/SKILL.md`, `skills/delivery/reference/help.md`, `skills/delivery/reference/entries.md`, `factory/scripts/next-action.ts`, `factory/skill-size-ceilings.json` (only if size changes), `docs/`, `README.md`, and `openspec/changes/archive/`.
- Preserves the generic boundary (`factory/scripts/generic-boundary.ts`): host-specific provider names appear only in `docs/` and `README.md`, never in `skills/delivery/`.
- No new dependencies and no mutation of run ledgers or resume packets.

## Out of Scope

- New UI panels, DAG visualization, or approval inbox controls (covered by `ROAD-12`).
- Changes to session provider polling, process stop logic, or authentication.
