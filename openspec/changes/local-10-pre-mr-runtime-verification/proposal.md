# Proposal: Add pre-MR runtime app verification to init, execute, and ship

## Why

Green unit tests, linters, and typecheckers prove code structure and isolated invariants, not that the application actually boots, serves a real user flow, and fails cleanly on invalid input. Adding a host-neutral pre-MR runtime verification contract catches broken user-facing flows and contract regressions between the green gate and holdout review, and surfaces concrete runtime verification evidence (or its absence) in `/delivery ship` release readiness briefs.

## What Changes

- Add `factory/scripts/runtime-verify.ts` (library + CLI: `discover`, `scaffold`, `record`, `check`) to:
  - Host-neutrally discover an existing runtime verification recipe in strict priority order: `.delivery/verify.md`, `.agents/skills/verify/SKILL.md`, existing host-local verify skills (`.cursor/skills/verify/SKILL.md`, `.claude/skills/verify/SKILL.md`), and fallback scripts (`scripts/verify.sh`, `scripts/check.sh`).
  - Scaffold a clean, host-neutral `.delivery/verify.md` template (`--app-kind cli|web|api|service`, refusing overwrite without `--force`, failing closed on path traversal or symlinks).
  - Determine whether a change touches `User-facing` or `Contract` surfaces (from `proposal.md` / `design.md` or explicit `--surfaces`).
  - Record and validate bounded (`<= 8 KiB`), secret-scrubbed runtime verification evidence at `.review/<changeName>/runtime-verify.json` (`head`, `recipePath`, `happyPathPassed`, `failureCasePassed`, bounded `output`, `status`) and format a crisp readiness-brief snippet (`Verified` or `"What the checks do not prove"`).
- Wire discovery and opt-in `.delivery/verify.md` scaffolding into `factory/scripts/delivery-init.ts` and `skills/delivery/workflows/setup.md` without coupling to any single host.
- Wire pre-MR runtime verification between green gates and holdout review in `skills/execute/SKILL.md` with detailed procedure in `skills/execute/reference/runtime-verify.md`.
- Wire `.review/<changeName>/runtime-verify.json` reporting into `skills/delivery/workflows/release-readiness.md`.
- Add unit, CLI, and workflow-contract tests in `factory/scripts/runtime-verify.test.ts`, `factory/scripts/delivery-init.test.ts`, and `skills/delivery/checks/delivery-specs.test.ts`.

## Capabilities

### New Capabilities

- `runtime-verification`: Host-neutral discovery, scaffolding, surface gating, bounded evidence recording, and readiness brief reporting for pre-MR runtime verification.

### Modified Capabilities

- `seamless-onboarding`: Detect existing verify recipes or scaffold `.delivery/verify.md` on operator opt-in during `/delivery init`.
- `release-readiness`: Cite verified pre-MR runtime evidence or explicitly list its absence under `"What the checks do not prove"`.

## Impact

- Adds `factory/scripts/runtime-verify.ts` and `factory/scripts/runtime-verify.test.ts`.
- Updates `factory/scripts/delivery-init.ts` and `factory/scripts/delivery-init.test.ts`.
- Updates `skills/execute/SKILL.md`, adds `skills/execute/reference/runtime-verify.md`, and updates `skills/delivery/workflows/setup.md`, `skills/delivery/workflows/release-readiness.md`, and `skills/delivery/checks/delivery-specs.test.ts` while keeping `factory/skill-size-ceilings.json` untouched.
- Adds OpenSpec change artifacts under `openspec/changes/local-10-pre-mr-runtime-verification`.
- Zero new runtime dependencies.

## Out of Scope

- Replacing Stage 5 deployed post-merge verification (`post-merge-verify.md`).
- Bundling or installing headless browser binaries.
- Requiring runtime verification for documentation-only or internal-only changes that declare no user-facing or contract surface.
