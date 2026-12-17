# Proposal: Unified `delivery` CLI binary and atomic `delivery step` stage gate

## Why

Today operators and skills must export `FACTORY_ROOT` and invoke dozens of separate scripts under `$FACTORY_ROOT/scripts/` (`stage-preflight.ts`, `conductor-bootstrap.ts`, `sdlc-constitution.ts`, `work-item-config.ts`, `config.ts`, `model-catalogue.ts`, `run-spend.ts`, `sessions.ts`) in strict sequence. That choreography inflates cold-start prompt budgets (`cold-start:auto` is 69,423 bytes and `cold-start:review` is 53,602 bytes in `factory/skill-size-ceilings.json`), drives 2×+ extra model calls on non-Claude runtimes, and creates brittle "LLM forgot one of six preamble commands" failures. Replacing repetitive per-stage shell choreography with one `delivery` CLI and an atomic `delivery step <stage>` transition command shrinks cold-start token load by 40%+ while making gate enforcement tighter and simpler to operate.

## What Changes

- Add `factory/bin/delivery.ts` and install a runnable `delivery` shim into `${DELIVERY_BIN_DIR:-$HOME/.local/bin}` during `install.sh` (supporting `delivery doctor`, `init`, `status`, `sessions`, `monitor`, `step`, `upgrade`, and `--version`), auto-resolving `_factory` from its own install location without requiring `FACTORY_ROOT`.
- Add `factory/scripts/step-gate.ts` (`delivery step <stage> ...`) that runs constitution preflight, mutation-guard gating, frozen run-contract verification, work-item provider verification, level/config resolution, required-tier model resolution, spend/budget gate evaluation, and optional session-dispatch start in **one** fail-closed JSON response.
- Refactor `skills/delivery/SKILL.md`, `workflows/auto.md`, `skills/draft/SKILL.md`, and `skills/execute/SKILL.md` to call `delivery step <stage>` instead of repeating multi-command preambles, lowering the recorded ceilings in `factory/skill-size-ceilings.json` (targeting `cold-start:auto` <= 42,000 bytes).
- Begin modularizing oversized scripts (`sessions.ts`, `forge-provider.ts`, `model-catalogue.ts`) by extracting shared domain libraries under `factory/lib/` without breaking existing direct script invocations.

## Capabilities

### New Capabilities

- `unified-delivery-cli`: Single `delivery` CLI entrypoint and atomic `delivery step <stage>` transition gate that returns complete validated stage-entry state in one JSON envelope.

### Modified Capabilities

- `generic-skill-packaging`: Install the `delivery` shim into `DELIVERY_BIN_DIR` and lower cold-start skill-size ceilings after collapsing repeated preamble choreography.
- `conductor-bootstrap-facts`: Subsume multi-command stage-entry preambles under `step-gate.ts` while preserving backward-compatible `conductor-bootstrap.ts` and `stage-preflight.ts` CLIs.

## Impact

- Adds `factory/bin/delivery.ts`, `factory/scripts/step-gate.ts`, and initial `factory/lib/` domain extractions; updates `install.sh`, `factory/RUNTIME.md`, stage `SKILL.md` files, and `factory/skill-size-ceilings.json`.
- Fully backward-compatible: existing `bun "$FACTORY_ROOT/scripts/*.ts"` invocations continue working unchanged for scripts, hooks, and tests.
- Cuts token cost and latency on every stage entry across every model family.

## Out of Scope

- Exposing factory commands over stdio MCP (covered by `ROAD-11`, which reuses `step-gate.ts` directly).
- Removing any deterministic gate, constitution rule, or human-owned stop.
