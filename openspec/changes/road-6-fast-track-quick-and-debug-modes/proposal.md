# Proposal: Fast-track `/delivery quick` lane and standalone `/delivery debug` workflow

## Why

Engineers spend most of their day on small, reversible changes (40-line bug fixes, copy or UI tweaks, isolated utility updates) and root-cause debugging. When a plugin forces epic grooming, multi-file OpenSpec scaffolding, and a multi-turn plan-freeze ceremony on every small task, developers bypass the plugin entirely — losing the very safeguards (mutation guard, test-first, `bar-guard.ts`, and independent holdout review) that prevent regressions. Adding a fast-track `/delivery quick <task>` lane that **never weakens verification or safety floors** and **automatically escalates to full `/delivery`** whenever a change crosses risk or size limits makes `delivery` the default tool for 100% of daily coding work.

## What Changes

- Add `/delivery quick <task>` (`skills/delivery/workflows/quick.md`) and deterministic `factory/scripts/quick-gate.ts`:
  - Runs mutation guard, creates a compact single-file brief (`.review/quick-<slug>/brief.md`) instead of a full `openspec/changes/` directory, runs characterization if needed, writes failing tests first (red gate), implements to green + lint + typecheck + `bar-guard.ts`, runs an independent holdout review, and opens a draft change (or stops cleanly on the local branch when no forge is configured).
  - **Fail-closed auto-escalation:** Runs `diff-scan.ts` and `risk-zones.ts` before committing/opening a change; if the diff touches any sensitive surface (`auth`, `crypto`, `data`, `contract`, `config`, `infra`, `dependencies`), any `oneWay` signal, any `.delivery/zones` red zone, or exceeds contained limits (`> 6` code files or `>= 400` changed lines), `quick-gate.ts` exits `3` and halts with an exact handoff to full `/delivery` (never silently continuing in quick mode).
- Add `/delivery debug <symptom>` (`skills/delivery/workflows/debug.md`): a read-only-first structured root-cause investigation workflow that requires reproducing the failure, stating explicit hypotheses, running one discriminating observation per hypothesis (reusing the premise-checkpoint discipline from `/execute`), and ending with a verified root-cause report plus optional handoff to `/delivery quick` or `/delivery triage`.
- Register `quick` and `debug` in `skills/delivery/SKILL.md`, `factory/scripts/next-action.ts`, and `skills/delivery/reference/help.md`.

## Capabilities

### New Capabilities

- `fast-track-delivery`: Lightweight single-task `/delivery quick` lane with all core safety/test/holdout gates intact and deterministic auto-escalation on sensitive or oversized diffs, plus `/delivery debug` root-cause investigation.

### Modified Capabilities

- `delivery-native-workflow`: Add `quick` and `debug` conductor verbs while keeping `SDLC-CONSTITUTION.md` safety floors and human-owned actions completely unchanged.

## Impact

- Adds `factory/scripts/quick-gate.ts` + tests, `skills/delivery/workflows/quick.md`, `skills/delivery/workflows/debug.md`; updates `next-action.ts`, `skills/delivery/SKILL.md`, `reference/help.md`, and `factory/skill-size-ceilings.json`.
- Keeps `quick` strictly gated by `mutation.guard` (`enforced`) and human-owned merge/close boundaries; `quick` NEVER auto-lands changes (`change-land` remains exclusive to approved `continuous-delivery: yes` auto runs).

## Out of Scope

- Auto-landing changes from `/delivery quick` (humans always merge quick changes).
- Parallel multi-ticket worktree fan-out inside `/delivery quick` (multi-ticket work belongs in `/delivery auto`).
