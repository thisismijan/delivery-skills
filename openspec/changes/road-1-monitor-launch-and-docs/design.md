# Design: First-class `/delivery monitor` command, documentation, and LOCAL-1..7 spec archive

## Architecture

1. **Conductor entry routing (`skills/delivery/SKILL.md`, `skills/delivery/reference/entries.md`, `factory/scripts/next-action.ts`):**
   - Register `monitor` as a read-only verb alongside `status`, `sessions`, `doctor`, and `help` in `next-action.ts` and Phase 0 of `skills/delivery/SKILL.md`.
   - Accept optional `--port <1024-65535>` (rejecting non-numeric, privileged, or out-of-range ports and rejecting any `--host` flag, preserving strict `127.0.0.1` loopback binding from `monitor-server.ts`).
   - Entry `monitor` bypasses work-item provider checks and `mutation.guard` checks so any operator can inspect local sessions immediately after install.
   - Keep `skills/delivery/SKILL.md` strictly within its ceiling in `factory/skill-size-ceilings.json` by placing argument details in `skills/delivery/reference/entries.md`.
2. **Help & operator documentation (`skills/delivery/reference/help.md`, `README.md`, `docs/workflow.md`, `docs/getting-started.md`, `docs/reference.md`):**
   - Add `/delivery monitor [--port <port>]` to `reference/help.md` in generic, host-neutral prose.
   - Document the six built-in monitor providers (`delivery`, `cursor-cloud`, `claude-code`, `codex-cli`, `cursor-cli`, `cursor-ide`), their capability flags (`canKill`, `hasTokens`, `hasLiveActivity`), and loopback security model in `docs/workflow.md`, `docs/reference.md`, and `README.md`.
3. **Archive `local-1`..`local-7`:**
   - Consolidate `openspec/changes/local-1-*` through `local-7-*` spec deltas into `openspec/specs/agent-session-monitor/spec.md` and move all seven directories under `openspec/changes/archive/` with dated prefixes.

## Dependencies & Ordering

- No upstream dependencies; can execute immediately in Phase A.
- `ROAD-12` builds directly on the archived `openspec/specs/agent-session-monitor/spec.md` established here.

## Test Seams

1. **Next-action routing seam (`selectNextAction` in `factory/scripts/next-action.ts`):**
   - *Catches:* `monitor` verb recognition, valid `--port` parsing, rejection of invalid ports or `--host`, and read-only classification without requiring a ledger or work-item provider.
   - *Misses:* Host terminal UX when opening a browser URL.
2. **Skill contract & boundary seam (`bun run test:skills`, `generic-boundary.test.ts`, `skill-size.test.ts`, `docs-commands.test.ts`):**
   - *Catches:* Help-sheet parity, generic-boundary leaks of host names into `skills/delivery/`, skill-size ceiling regressions, and stale documented commands.
   - *Misses:* Visual review of prose clarity in `README.md`.

## Rejected Alternatives

- **Binding `--host` via `/delivery monitor --host 0.0.0.0`:** Rejected because `monitor-server.ts` intentionally enforces `127.0.0.1` loopback-only binding to prevent unauthenticated LAN exposure of Kill endpoints.
- **Leaving `local-1`..`local-7` unarchived alongside new roadmap changes:** Rejected because unarchived completed changes clutter `openspec/changes/` and fragment the canonical `agent-session-monitor` spec.
