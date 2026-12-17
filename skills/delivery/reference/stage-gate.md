# Stage gate and Phase 1 scripts

Read this reference when inspecting low-level Phase 1 gate scripts, freezing or superseding a run contract, or running stage checks outside `delivery step`.

## Atomic stage gate (`delivery step`)

`delivery step <stage>` (fallback: `bun "${FACTORY_ROOT}/scripts/step-gate.ts" <stage>`) runs every mandatory stage-entry invariant in one fail-closed call and emits one JSON object `{ ok, stage, repoRoot, level, config, contract, nextAction, spend, models, sessionDispatch, failures }`:

```
delivery step <stage> [--repo <root>] [--run-id <id>] [--ticket <key>] \
  [--contract <path>] [--level <min|standard|max>] [--args <raw>] \
  [--status <status>] [--start-session --subagent <name> --tier <tier>]
```

- Exit `0`: every invariant passed and the budget gate is not paused.
- Exit `3`: enforced budget ceiling reached (`spend.gate === "pause"`, `[paused: budget]`). Pause without crashing or bypassing the ceiling; read `reference/budget-gate.md`.
- Exit `1`: terminal preflight, constitution, mutation-guard, contract, level, work-item, or model-capability failure (`failures` lists every failed check). Zero side effects or session writes occur.

## Underlying scripts

Every individual script remains directly callable for diagnostics, contract lifecycle operations, and hooks:

- **Constitution and run contracts** (run each as `bun "${FACTORY_ROOT}/<script>" <arguments>`):
  ```
  scripts/sdlc-constitution.ts preflight
  scripts/sdlc-constitution.ts freeze <draft.json>
  scripts/sdlc-constitution.ts check <run-contract.json> <stage> [ticket-key]
  scripts/sdlc-constitution.ts supersede <current.json> <proposal.json>
  scripts/sdlc-constitution.ts report <run-contract.json> <stage> <results.json> [ticket-key]
  ```
  - `bun "${FACTORY_ROOT}/scripts/sdlc-constitution.ts" level <run-contract.json> [requested-level]` (use printed level as `DELIVERY_LEVEL`; non-zero exit is a terminal stop)
- **Stage mutation boundary (`canStartStage`):**
  - `bun "${FACTORY_ROOT}/scripts/stage-gating.ts" <stage> "${FACTORY_ROOT}/runtime-manifest.json" [<key-or-id>]`
  - Required before mutating stages (`init`, `draft`, `execute`, `address-comments`, `archive`, `auto`, `improve-apply`, `improve-rollback`). Non-zero exit → stop with the printed reason and give the operator the handoff brief it prints on standard error. Read-only stages still run.
- **Conductor bootstrap (spend, next action, contract):**
  - `scripts/conductor-bootstrap.ts <repo-root> <run-id> <args> <status|-> [context.json]`
  - `bun "${FACTORY_ROOT}/scripts/conductor-bootstrap.ts" <repo-root> <run-id> <args> <status|-> [context.json]`
  - Run once before the next mutating stage (already executed inside `delivery step`). Non-zero exit is a terminal stop: do not start the mutating stage, and do not guess the next action or the contract identity.
- **Work-item provider validation:**
  - `bun "${FACTORY_ROOT}/scripts/work-item-config.ts" check "$(git rev-parse --show-toplevel)" "${FACTORY_ROOT}/runtime-manifest.json"`
- **Runtime model resolution:**
  - Record exact advertised runtime model identifiers to `.delivery/routing/model-inventory.<host>.json` (or legacy `.delivery/routing/model-inventory.json`) with `version: 1`, `recordedAt`, and `models`.
  - `bun "${FACTORY_ROOT}/scripts/model-catalogue.ts" resolve <tier> <inventory>` resolves the exact live identifier; `evaluation-only` models never run live.
