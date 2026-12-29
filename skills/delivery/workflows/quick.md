# Workflow: quick

Fast-track a single small, reversible change without multi-ticket grooming or full OpenSpec ceremony, while preserving every verification and safety gate (mutation guard, characterization, test-first red gate, green + lint + typecheck + `bar-guard.ts`, deterministic auto-escalation via `quick-gate.ts`, and independent frontier holdout review).

## Loop

One bounded, single-change task per branch: at most `6` code files, fewer than `400` changed lines, reversible, and touching no sensitive surfaces (`data`, `contract`, `config`, `auth`, `crypto`, `infra`, `dependencies`) and no `.delivery/zones` red zones.

## Trigger

**Event:** operator invokes `/delivery quick <task>` in a runtime session with cwd = **target repo** and an enforced `mutation.guard`.

## Hard rules

- **Enforced mutation guard required.** Never start without a passing `delivery step quick` (`scripts/step-gate.ts`) check. No frozen epic contract or work-item provider is required because scope is one bounded local task.
- **No weakened verification.** Red gate, green gate, lint, typecheck, `bar-guard.ts` (`--no-exemptions`), and independent frontier `holdout-reviewer` are mandatory. Never skip or soften tests.
- **Fail-closed auto-escalation.** `scripts/quick-gate.ts check` decides eligibility deterministically; prose never overrides exit `3`.
- **Never auto-land.** `/delivery quick` NEVER invokes `forge-provider.ts land` and NEVER auto-merges or auto-closes a change. Humans always review and merge quick changes.

## Steps

### 1. Gate entry, branch cleanly, and write the brief

Run the atomic stage gate before any write:

```
delivery step quick --repo "<repoRoot>" --args "quick <task>"
```

(Fallback when `delivery` is not on `PATH`: `bun "${FACTORY_ROOT}/scripts/step-gate.ts" quick --repo "<repoRoot>" --args "quick <task>"`.) Non-zero exit is a terminal stop. Confirm a clean working tree on a new branch off `<default-branch>`, create `<reviewDir>` (`.review/quick-<slug>`), and write `.review/quick-<slug>/brief.md` with 1 to 3 concrete Given/When/Then acceptance criteria, an `## Impact` section listing backticked planned file paths, and an explicit out-of-scope line. Verify: the stage gate exited `0` and `.review/quick-<slug>/brief.md` exists on the new branch.

### 2. Characterization check

Run `bun "${FACTORY_ROOT}/scripts/characterize.ts" check "<repoRoot>" "<reviewDir>"`. On exit `0`, proceed. On exit `3`, pin the existing behaviour of every listed file with characterization tests before modifying it. On exit `1`, stop and escalate.

### 3. Write failing tests first (red gate)

Unless `scripts/apply-mechanical-edit.ts` proves `apply: "script"` for a bounded mechanical edit, write durable tests from `.review/quick-<slug>/brief.md` first, write `<reviewDir>/red-command.json`, and run:

```
bun "${FACTORY_ROOT}/scripts/test-gate.ts" "<reviewDir>/red-command.json" red --out "<reviewDir>/red-gate-<test-commit>.json"
```

Only exit `0` proceeds. Non-zero stops and escalates.

### 4. Implement and run green, lint, typecheck, and bar-guard

Implement the bounded change, format before committing, and run the green gate (`bun "${FACTORY_ROOT}/scripts/test-gate.ts" "<reviewDir>/green-command.json" green --out "<reviewDir>/green-gate-<source-commit>.json"`), lint, and typecheck in parallel. Once green, run the lowered-bar guard with zero exemptions:

```
bun "${FACTORY_ROOT}/scripts/bar-guard.ts" "<repoRoot>" --no-exemptions <default-branch> HEAD --out "<reviewDir>/bar-guard.json"
```

If any check fails, repair source code (never weaken tests) within `maxFixAttempts` from `scripts/config.ts`, or stop and escalate.

### 5. Enforce deterministic eligibility (`quick-gate.ts`)

Run:

```
bun "${FACTORY_ROOT}/scripts/quick-gate.ts" check "<repoRoot>" <default-branch> HEAD --brief "<reviewDir>/brief.md"
```

Save the JSON output to `<reviewDir>/quick-gate.json`.
- Exit `0` (`eligible: true`): continue to Step 6.
- Exit `3` (`eligible: false`): **stop immediately**. Do not open a quick MR and do not override the gate. Preserve the branch and `.review/quick-<slug>/brief.md`, print every blocking reason from the JSON output, and hand off with the exact `escalationCommand` to full `/delivery`.
- Any other non-zero exit: stop and escalate.

### 6. Independent frontier holdout review

Capture `git diff <default-branch>...HEAD > "<reviewDir>/diff.patch"` and build `<reviewDir>/review-packet.md` with `scripts/review-packet.ts` containing only `.review/quick-<slug>/brief.md`, the diff, the test files, and persisted gate artifacts (`red-gate-*.json`, `green-gate-*.json`, lint, typecheck, `bar-guard.json`, `quick-gate.json`). When default-branch `.agents/skills/{design-principles,project-goals}/SKILL.md` exist, write `bun "${FACTORY_ROOT}/scripts/project-skills.ts" format-default "<repoRoot>" --head HEAD > "<reviewDir>/project-skills.md"` and pass it via `--context`. Never pass implementer reasoning. Dispatch the read-only `holdout-reviewer` on the resolved frontier model from Step 1 and route its `ReviewVerdict` JSON with:

```
bun "${FACTORY_ROOT}/scripts/review-route.ts" "<reviewDir>/holdout-verdict.json" <attempt> <maxAttempts>
```

Only `approve` proceeds; `fix` loops back to Step 4 within `maxAttempts`; `escalate` stops without opening a change.

### 7. Publish draft change or stop on local branch

On `approve`:
- If a forge is configured, check `<reviewDir>/create-input.json` with `bun "${FACTORY_ROOT}/scripts/change-description.ts" check "<reviewDir>/create-input.json"`, push the branch, and open a draft change through:

```
bun "${FACTORY_ROOT}/scripts/forge-provider.ts" create "<reviewDir>/create-input.json"
```

- If no forge is configured, report the verified local branch name, head commit SHA, brief path, and persisted gate artifacts cleanly.
- **Never invoke `forge-provider.ts land` or auto-merge.** Verify: either a draft change URL was returned or the verified local branch summary was reported, with no merge performed.

## Error recovery

| Failure | Fix |
|---------|-----|
| `delivery step quick` / `step-gate.ts` exits non-zero (missing `mutation.guard` or frontier model) | Stop closed; show the printed failure and handoff brief without editing files |
| `characterize.ts` exits `3` (untested existing file or yellow zone) | Write and pass characterization tests pinning current behaviour before Step 3 |
| `test-gate.ts` red or green fails | Repair source (never weaken tests) within `maxFixAttempts`; if still failing, stop and escalate |
| `bar-guard.ts` exits `3` (lowered-bar hit) | Restore removed assertions, skipped/deleted tests, thresholds, suppressions, or stubs; re-run Step 4 |
| `quick-gate.ts check` exits `3` (sensitive surface, red zone, `oneWay`, `loweredBar`, or `> 6` files / `>= 400` lines) | Stop quick mode, preserve the branch and `.review/quick-<slug>/brief.md`, and hand off using `escalationCommand` for full `/delivery` |
| `holdout-reviewer` returns `fix` or `escalate` via `review-route.ts` | On `fix`, repair source and re-run Steps 4 to 6 within `maxAttempts`; on `escalate`, stop without opening a change |
| `forge-provider.ts create` fails or forge is unconfigured | Keep commits on the local branch, report the verified branch and error or local-only status, and stop without merging |

## Never

- Never invoke `forge-provider.ts land`, auto-merge, or close a change request.
- Never bypass `delivery step quick` (`scripts/step-gate.ts`), `test-gate.ts`, `bar-guard.ts`, `quick-gate.ts check`, or independent frontier `holdout-reviewer`.
- Never continue in quick mode after `quick-gate.ts check` exits `3`.
- Never modify or weaken tests to pass green or `bar-guard.ts`.

## Terminal stops

- `delivery step quick` / `scripts/step-gate.ts` exits non-zero (missing enforced `mutation.guard` or missing frontier model).
- `scripts/quick-gate.ts check` exits `3` (auto-escalate to full `/delivery` with preserved branch and brief) or exits `1` (unreadable diff or zones).
- Red gate, green gate, lint, typecheck, or `bar-guard.ts` remains failing after `maxFixAttempts`.
- `holdout-reviewer` routes to `escalate` via `scripts/review-route.ts`.

## Ledger writes

- Quick mode operates on one bounded local task and writes no epic run ledger by default; when invoked inside an active run ledger, record only the branch, brief path, and draft change ref (or escalation stop) through `scripts/ledger-store.ts`.
