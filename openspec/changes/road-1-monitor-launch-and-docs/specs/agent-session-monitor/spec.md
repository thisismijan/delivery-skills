# Spec Delta

## Purpose

Expose the existing localhost agent session monitor as a first-class read-only `/delivery monitor` command, document it for operators, and archive the completed `LOCAL-1`..`LOCAL-7` OpenSpec changes into the canonical `agent-session-monitor` spec.

## MODIFIED Requirements

### Requirement: Delivery conductor read-only entry routing
The delivery conductor SHALL recognize `monitor` (with an optional `--port <port>` argument where `<port>` is an integer from `1024` to `65535`) as a read-only entry that starts or prints the loopback `scripts/monitor-server.ts` invocation without requiring a confirmed work-item provider, run ledger, or enforced `mutation.guard`.

#### Scenario: Operator invokes `/delivery monitor` without prior repository init
- **GIVEN** a target git repository that has not run `/delivery init` and has no `.delivery/work-items.json`
- **WHEN** `selectNextAction` evaluates `monitor`
- **THEN** it routes to the read-only monitor action using the default port `4319` on `127.0.0.1` without demanding work-item selection or mutation-guard enforcement

#### Scenario: Operator supplies a valid custom port
- **GIVEN** a caller invokes `/delivery monitor --port 4500`
- **WHEN** `selectNextAction` parses the arguments
- **THEN** it routes to `scripts/monitor-server.ts` with `--port 4500`

#### Scenario: Operator supplies an invalid port or non-loopback host flag
- **GIVEN** a caller invokes `/delivery monitor --port 80` or `/delivery monitor --host 0.0.0.0`
- **WHEN** `selectNextAction` validates the arguments
- **THEN** it fails closed with a non-zero stop explaining the valid unprivileged port range and loopback-only restriction

### Requirement: Operator help and documentation parity
The delivery help sheet (`skills/delivery/reference/help.md`) SHALL list `/delivery monitor` in host-neutral wording, operator documentation (`README.md`, `docs/workflow.md`, `docs/reference.md`) SHALL document the localhost monitor and its providers, and `openspec/specs/agent-session-monitor/spec.md` SHALL hold the folded requirements of `LOCAL-1`..`LOCAL-7`.

#### Scenario: Generic boundary and skill size checks pass after adding monitor routing
- **GIVEN** `/delivery monitor` is added to `skills/delivery/SKILL.md`, `reference/help.md`, and `reference/entries.md`, and provider details are documented under `docs/` and `README.md`
- **WHEN** `bun run test` runs `generic-boundary.test.ts`, `skill-size.test.ts`, and `skills/delivery/checks`
- **THEN** all checks pass with zero forbidden host tokens in `skills/` and no unapproved ceiling overruns
