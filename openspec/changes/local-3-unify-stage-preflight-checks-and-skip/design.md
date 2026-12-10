# Design

## Context

See `proposal.md`. Every stage skill currently spells out up to four separate shell commands at startup (`sdlc-constitution.ts preflight`, `sdlc-constitution.ts check`, `stage-gating.ts`, and `work-item-config.ts check`) and two commands after every scripted worker skip (`record-skip.ts persist` followed by `routing-scorecard.ts`). This duplicates instructions across `skills/draft/SKILL.md`, `skills/execute/SKILL.md`, `skills/address-comments/SKILL.md`, `skills/groom/SKILL.md`, and their reference files, costs tokens on every skill load, and allows a caller to persist a skip without refreshing the scorecard when `routingProfiling` is `off`.

Existing modules (`factory/scripts/sdlc-constitution.ts`, `factory/scripts/stage-gating.ts`, `factory/scripts/work-item-config.ts`, `factory/scripts/record-skip.ts`, `factory/scripts/record-routing.ts`, and `factory/scripts/routing-scorecard.ts`) already own the deterministic rules. `factory/scripts/record-routing.ts` (`loadObservations`) already skips `scorecard.json` and non-`.json` files such as `scorecard.md` inside `<routing-root>/<run-id>/`, and skips subdirectories such as `skips/`. The change composes these existing helpers directly rather than duplicating logic.

## Goals / Non-Goals

**Goals:**
- Provide `factory/scripts/stage-preflight.ts` (new) as a single fail-closed stage-entry check composing constitution verification, optional run-contract validation, `canStartStage` mutation gating, and `workItemSelectionStatus` work-item verification.
- Make `factory/scripts/record-skip.ts persist` save the skip batch and refresh `scorecard.json` and `scorecard.md` in one call even when `ROUTING_PROFILING` is `off`, without estimating tokens saved.
- Trim repeated preflight and skip-scorecard boilerplate from stage skills and references, update `docs/reference.md`, `factory/CONVENTIONS.md`, and contract tests, and lock lowered byte ceilings in `factory/skill-size-ceilings.json`.

**Non-Goals:**
- Replacing or changing `factory/scripts/conductor-bootstrap.ts` or `skills/delivery/SKILL.md` conductor bootstrap behavior.
- Changing positional arguments or adding defaults for `forge-provider.ts` or `work-item-provider.ts` (LOCAL-4).
- Weakening fail-closed gating, changing which stages are mutating vs read-only, or making skip recording depend on `ROUTING_PROFILING`.

## Decisions

- **Stage preflight types, CLI, and composition (`factory/scripts/stage-preflight.ts` (new)):**
  - Exported constants and types:
    - `STAGE_PREFLIGHT_INVOCATION = "scripts/stage-preflight.ts <stage> <repo-root> <runtime-manifest.json> [--contract <run-contract.json> | --run-id <run-id>] [--ticket <work-item-key>]"`
    - `WORK_ITEM_STAGES = new Set(["draft", "execute", "address-comments"])`
    - `PreflightCheckId = "constitution" | "mutationGate" | "runContract" | "workItemConfig"`
    - `PreflightCheck`: `{ id: PreflightCheckId; status: "passed" | "failed" | "skipped"; ok: boolean; detail: string }`
    - `StagePreflightResult`: `{ ok: boolean; stage: string; checks: PreflightCheck[]; failures: string[] }`, where each entry in `failures` is `"<id>: <detail>"` for every check with `ok === false`.
    - `StagePreflightArgs`: `{ stage: string; repoRoot: string; manifestPath: string; contractPath?: string; runId?: string; ticketKey?: string }`
    - `parseStagePreflightArgs(argv: readonly string[]): StagePreflightArgs`: validates the three required positional args (`stage`, `repoRoot`, `manifestPath`) and optional `--contract`, `--run-id`, and `--ticket` flags (rejecting missing values, duplicate flags, unknown flags, extra positional args, or both `--contract` and `--run-id`). CLI maps `parseStagePreflightArgs` errors to stderr usage output and exit code `2`.
    - `runStagePreflight(options: StagePreflightArgs & { factoryRoot?: string; env?: NodeJS.ProcessEnv }): Promise<StagePreflightResult>`: defaults `factoryRoot` to `defaultFactoryRoot()` (from `factory/scripts/sdlc-constitution.ts`) and `env` to `process.env`.
  - Runs the four checks in deterministic order:
    1. `constitution`: calls `loadConstitution(factoryRoot)`.
    2. `mutationGate`: calls `loadRuntimeManifest(manifestPath)` (from `factory/scripts/runtime-manifest.ts`) and `canStartStage({ stage, runtime })` (from `factory/scripts/stage-gating.ts`).
    3. `runContract`:
       - When `contractPath` is provided: reads and validates that exact file with `parseFrozenRunContract` and `checkRunContract({ frozen, constitution, stage, ticketKey })`. A missing or unreadable file fails closed (`status: "failed", ok: false`).
       - When `runId` is provided: validates `runId` with `SafePathSegment.parse(runId)` (from `factory/scripts/task-profile.ts`; invalid values fail closed as a failed `runContract` check) and resolves `join(resolveStateRoot(env, repoRoot), "runs", `${runId}.run-contract.json`)` via `resolveStateRoot` from `factory/scripts/improvement-state.ts` (which honors `DELIVERY_STATE_ROOT` when set, otherwise `<repoRoot>/.delivery`). If the contract file exists, it validates with `parseFrozenRunContract` + `checkRunContract`; if absent, it records `{ id: "runContract", status: "skipped", ok: true, detail: "no run contract exists" }`.
       - When neither is provided: records `{ id: "runContract", status: "skipped", ok: true, detail: "no run contract provided" }`.
       - If `constitution` failed while a contract check was requested, `runContract` records `status: "failed", ok: false` because the contract cannot be checked against the live constitution.
    4. `workItemConfig`: for stages in `WORK_ITEM_STAGES`, calls `workItemSelectionStatus(repoRoot, runtime)` (from `factory/scripts/work-item-config.ts`). `state === "ready"` passes with `describeSelection(status.selection)`; any other state, thrown error, or missing runtime manifest fails closed (`status: "failed", ok: false`). For stages outside `WORK_ITEM_STAGES` (such as `groom` and `review`), records `{ id: "workItemConfig", status: "skipped", ok: true, detail: "stage does not require a work-item provider" }`.
  - CLI prints `JSON.stringify(result)` to stdout and exits `0` when `result.ok === true`, `1` when `result.ok === false`, and `2` on invalid CLI arguments.

- **How stage skills invoke `stage-preflight.ts`:**
  - `skills/draft/SKILL.md`, `skills/execute/SKILL.md`, and `skills/address-comments/SKILL.md` invoke:
    `bun "${FACTORY_ROOT}/scripts/stage-preflight.ts" <stage> "$(git rev-parse --show-toplevel)" "${FACTORY_ROOT}/runtime-manifest.json" [--contract <run-contract.json>] --ticket <work-item-key>`
    Each skill states that if `.delivery/runs/<id>.run-contract.json` exists OR the ledger records `continuous-delivery: yes`, the caller MUST pass `--contract <run-contract.json>` (so a missing contract file under `continuous-delivery: yes` fails closed through `--contract` rather than being skipped). On a standalone single-stage run with no run contract and no `continuous-delivery: yes`, `--contract` is omitted. Each skill preserves its `SDLC-CONSTITUTION.md` precedence statement, non-zero exit terminal stop, and `/delivery init` remedy for missing work-item configuration.
  - `skills/groom/SKILL.md` forbids invoking `git` (Hard rules). It passes `"<repoRoot>"` (the target repository directory, matching its existing `explorer-context.ts head "<repoRoot>"` and `groom-paths.ts verify "<repoRoot>"` calls without calling `git`):
    `bun "${FACTORY_ROOT}/scripts/stage-preflight.ts" groom "<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json"`
    Because `groom` is in `READ_ONLY_STAGES` and outside `WORK_ITEM_STAGES`, `stage-preflight.ts` verifies the live constitution and stage gating (`allowed: true`) and skips `runContract` and `workItemConfig` cleanly. Its hard-rule script allowlist is updated to include `stage-preflight.ts` and `record-skip.ts`.

- **Combined skip + scorecard refresh (`factory/scripts/record-skip.ts` + `factory/scripts/routing-scorecard.ts`):**
  - Export `writeRunRoutingScorecard(root: string, runId: string, observations: RoutingObservation[], skips: SkippedDispatch[]): Promise<{ scorecard: RunRoutingScorecard; jsonPath: string; markdownPath: string }>` from `factory/scripts/routing-scorecard.ts`, reusing `buildRunRoutingScorecard` and `formatRunRoutingScorecard`. Use `import type { SkippedDispatch } from "./record-skip"` at module top-level and dynamic `await import("./record-skip")` inside `routing-scorecard.ts`'s `import.meta.main` block so the static module graph stays acyclic (`record-skip.ts` -> `routing-scorecard.ts`).
  - Keep `persistSkipBatch(root, runId, input, recordedAt?)` returning `Promise<string[]>` unchanged for existing library callers.
  - Export `RECORD_SKIP_PERSIST_INVOCATION = "scripts/record-skip.ts persist <routing-root> <run-id> <skips.json>"` and `persistSkipWithScorecard(root: string, runId: string, input: unknown, recordedAt?: string): Promise<{ paths: string[]; scorecard: string; scorecardJson: string; workersAvoided: RunRoutingScorecard["workersAvoided"] }>` in `factory/scripts/record-skip.ts`. It calls `persistSkipBatch` first (failing closed before touching any scorecard on invalid worker, hostile path, or duplicate `skipId`), then loads observations (`loadObservations` from `factory/scripts/record-routing.ts`, which ignores `scorecard.json`, `scorecard.md`, and `skips/`) and skips (`loadSkips`), and calls `writeRunRoutingScorecard`.
  - Update `record-skip.ts`'s `persist` CLI subcommand to call `persistSkipWithScorecard` and print `{"paths":[...],"scorecard":"<markdownPath>"}` (a backwards-compatible superset of `{"paths":[...]}`).
  - Keep `routing-scorecard.ts` CLI working unchanged because `routing-profiling.md` calls it after `record-routing.ts` when profiling is `always`.

- **Skill, doc, contract-test, and ceiling updates:**
  - Replace repeated `record-skip.ts persist` + `routing-scorecard.ts` pairs with single-call `record-skip.ts persist` across `skills/draft/SKILL.md`, `skills/execute/reference/scripted-edit.md`, `skills/address-comments/SKILL.md`, `skills/address-comments/reference/empty-scope.md`, `skills/address-comments/reference/mechanical-edit-unit.md`, `skills/address-comments/reference/suggestion-apply.md`, `skills/groom/SKILL.md`, `skills/code-review-max/reference/no-lenses.md`, `skills/delivery/workflows/release-readiness.md`, and `factory/reference/model-evaluation.md`.
  - Update `docs/reference.md` and `factory/CONVENTIONS.md`, align the contract assertions in `factory/scripts/workflow-contracts.test.ts` and `factory/scripts/first-pass-readiness.test.ts`, and lower the ceilings for trimmed skills in `factory/skill-size-ceilings.json` using `bun scripts/skill-size.ts raise <skill-path>`.

## Test Seams

Standing authorization from `continuous-delivery: yes` in the frozen run contract covers this seam selection.

1. **Public module + CLI seam for `factory/scripts/stage-preflight.ts` (`factory/scripts/stage-preflight.test.ts` (new)):**
   - Exercises both `runStagePreflight(...)` directly and the Bun subprocess CLI (`bun factory/scripts/stage-preflight.ts ...`) against temporary directories with real `sdlc-constitution.json`/`SDLC-CONSTITUTION.md`, runtime manifests, frozen run contracts, and `.delivery/work-items.json`.
   - *Catches:* exit-code regressions (0/1/2), fail-closed behavior for every check, `--contract` vs `--run-id` vs omitted behavior, read-only vs mutating vs work-item stage routing, JSON output shape.
   - *Misses:* live host hook enforcement (covered separately by `factory/scripts/stage-gating.test.ts` and `factory/scripts/commit-guard.test.ts`).
2. **Public module + CLI seam for `factory/scripts/record-skip.ts` (`factory/scripts/record-skip.test.ts`):**
   - Exercises `persistSkipWithScorecard(...)` and the `record-skip.ts persist` CLI in isolated temp directories with `ROUTING_PROFILING=off` and unset, with and without prior routing observations, and with invalid/duplicate inputs.
   - *Catches:* stale or missing scorecard on skip, unwanted dependence on `ROUTING_PROFILING`, token-savings estimate regressions, scorecard pollution of `loadObservations`, and non-atomic scorecard writes after failed persistence.
   - *Misses:* host-level telemetry capture (outside scope of skip recording).
3. **Pack contract and ceiling seam (`factory/scripts/workflow-contracts.test.ts`, `factory/scripts/first-pass-readiness.test.ts`, `factory/scripts/skill-size.test.ts`):**
   - Verifies live skill markdown, references, operator docs, and `factory/skill-size-ceilings.json` stay in sync with the new commands and lowered byte ceilings.
   - *Catches:* drifted invocations, missing doc entries, or unlowered/exceeded skill ceilings.
   - *Misses:* LLM adherence to skill prose at runtime.

These three seams are the smallest complete proof because every new behavior is owned by a deterministic script or pack contract already tested by `bun run test` in `factory/`.

## Rejected alternatives

- **Add a new `record-skip.ts record` subcommand instead of updating `persist`:** Rejected because keeping `persist` without scorecard refresh leaves a footgun where callers can still forget to update the scorecard, whereas making `persist` refresh the scorecard is backwards-compatible and eliminates the two-step mistake everywhere.
- **Auto-scan all `*.run-contract.json` files under `.delivery/runs/` when no `--contract` or `--run-id` is passed:** Rejected because `.delivery/runs/` retains completed runs; guessing among multiple run contracts risks false failures on unrelated runs or silently missing an out-of-scope ticket.
- **Merge stage preflight into `conductor-bootstrap.ts`:** Rejected because `LOCAL-3` explicitly places replacing `conductor-bootstrap.ts` out of scope and stage skills run independently without conductor ledger state.
- **Add `stage-preflight.ts` to `skills/code-review-max/SKILL.md` and `skills/mr-review/SKILL.md`:** Rejected because those read-only review skills do not currently run preflight commands and adding one would either increase their byte size or require unrelated prose edits that risk overlapping sibling changes.

## Risks / Trade-offs

- [Existing callers parsing `record-skip.ts persist` stdout] -> Output stays valid JSON with the existing `paths` array and adds `scorecard`; existing `persistSkipBatch` library return type (`Promise<string[]>`) is preserved unchanged.
- [Circular import between `record-skip.ts` and `routing-scorecard.ts`] -> Avoided by using `import type` at module top-level in `routing-scorecard.ts` and loading `loadSkips` lazily inside `routing-scorecard.ts`'s CLI entry block.
- [Sibling parallel workers editing `SKILL.md` files] -> Edits are localized to preflight headers, hard-rules bullets, and skip blocks, leaving trailing invariants sections untouched for `LOCAL-6` and leaving `skills/delivery/SKILL.md` untouched for `LOCAL-1`/`LOCAL-2`.
