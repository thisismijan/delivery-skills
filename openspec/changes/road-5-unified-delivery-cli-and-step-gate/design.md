# Design: Unified `delivery` CLI binary and atomic `delivery step` stage gate

## Architecture

1. **Unified CLI shim (`factory/bin/delivery.ts` + `install.sh`):**
   - `install.sh` writes an executable POSIX wrapper at `${DELIVERY_BIN_DIR:-$HOME/.local/bin}/delivery` pointing to the installed `_factory/bin/delivery.ts` via `exec bun ...` (respecting `DELIVERY_FACTORY_ROOT` override when explicitly set).
   - Subcommands dispatch to existing tested modules in-process (zero redundant Bun process spawns):
     - `delivery doctor` -> `scripts/doctor.ts`
     - `delivery init [...]` -> `scripts/delivery-init.ts`
     - `delivery status [...]` -> ledger summary view
     - `delivery sessions [...]` -> `scripts/sessions.ts`
     - `delivery monitor [...]` -> `scripts/monitor-server.ts`
     - `delivery step <stage> [...]` -> `scripts/step-gate.ts`
     - `delivery version` -> prints pack version, constitution hash, and resolved factory root.
2. **Atomic stage-entry gate (`factory/scripts/step-gate.ts`, new):**
   - CLI: `delivery step <stage> [--repo <root>] [--run-id <id>] [--ticket <key>] [--contract <path>] [--level <min|standard|max>] [--args <raw>] [--status <status>] [--start-session --subagent <name> --tier <tier>]`.
   - Executes all mandatory entry invariants in deterministic fail-closed order:
     1. `runStagePreflight` (constitution, mutation guard for mutating stages, frozen run contract, work-item selection).
     2. `loadConfig` + frozen contract level enforcement (`sdlc-constitution.ts level`).
     3. `bootstrapFacts` (next action, spend snapshot, budget gate check).
     4. `resolveAvailableModel` for every tier the stage requires (`standard`, `frontier`, optional `secondFamily`) against the host-scoped model inventory.
     5. Optional `sessions.ts start` registration when `--start-session` is supplied.
   - Outputs one Zod-validated JSON object `{ ok, stage, repoRoot, level, config, contract, nextAction, spend, models, sessionDispatch, failures }`.
   - Exits `0` only when every required invariant passes and budget gate is not `pause`; exits `3` on budget pause (`[paused: budget]`), and exits `1` on any terminal preflight, contract, constitution, or capability failure.
3. **Cold-start slimming & `factory/lib/` extraction:**
   - Replace multi-command preambles in `skills/delivery/SKILL.md`, `workflows/auto.md`, `skills/draft/SKILL.md`, and `skills/execute/SKILL.md` with the single `delivery step` invocation (keeping a fallback note to `bun "$FACTORY_ROOT/scripts/step-gate.ts"` when `delivery` is not on `PATH`).
   - Run `bun scripts/skill-size.ts raise` downward to lock in the reduced cold-start ceilings in `factory/skill-size-ceilings.json`.
   - Extract pure helpers from `sessions.ts` (3,754 LOC) into `factory/lib/sessions/` (`schema.ts`, `store.ts`, `evaluate.ts`) so `scripts/sessions.ts` becomes a clean thin CLI wrapper.

## Dependencies & Ordering

- Builds naturally after `ROAD-1` (monitor verb) and `ROAD-2` (cleaner install/quick init).
- Unlocks `ROAD-6` (fast-track `quick` lane reuses `step-gate.ts`) and `ROAD-11` (`delivery-mcp` exposes `step-gate.ts` as its primary tool).

## Test Seams

1. **Atomic gate seam (`evaluateStepGate` in `factory/scripts/step-gate.ts`):**
   - *Catches:* Short-circuiting on constitution/mutation/contract/work-item failure, level mismatch stop, budget pause exit `3`, model tier resolution, and single-call JSON shape conformance.
   - *Misses:* Host `PATH` configuration outside the shell.
2. **CLI & install packaging seam (`install-packaging.test.ts` + `factory/bin/delivery.test.ts`):**
   - *Catches:* `delivery` shim installation into `DELIVERY_BIN_DIR`, zero-env factory resolution without `FACTORY_ROOT`, exit-code propagation, and rollback on failed install.
3. **Cold-start & contract seam (`skill-size.test.ts`, `workflow-contracts.test.ts`, `trajectory-check.test.ts`):**
   - *Catches:* Verified reduction of `cold-start:auto` ceiling without dropping any mandatory constitution or stage invariant.

## Rejected Alternatives

- **Compiling `delivery` into platform-specific native binaries via `bun build --compile`:** Rejected because cross-OS binary distribution complicates offline store sync (`adapters/cursor/install-store.sh`) and adds large binaries; a tiny POSIX shim over installed `_factory/bin/delivery.ts` stays portable, inspectable, and sub-kilobyte.
- **Deleting individual `factory/scripts/*.ts` files:** Rejected to preserve full backward compatibility with existing tests, hooks (`commit-guard.ts`), and operator scripts.
