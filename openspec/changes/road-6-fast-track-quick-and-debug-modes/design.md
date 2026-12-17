# Design: Fast-track `/delivery quick` lane and standalone `/delivery debug` workflow

## Architecture

1. **Deterministic quick-mode eligibility gate (`factory/scripts/quick-gate.ts`, new):**
   - CLI: `bun "$FACTORY_ROOT/scripts/quick-gate.ts" check <repoRoot> <base-sha> <head-sha>`.
   - Invokes `scanDiff` from `factory/scripts/diff-scan.ts` (reusing its exact `SURFACES`, `oneWay`, `loweredBar`, and `.delivery/zones` evaluation) and `measure` thresholds from `factory/scripts/review-fanout.ts` (`<= 6` non-spec files, `< 400` changed lines).
   - Evaluates strict containment rules:
     - `eligible: false` (exit `3`) if ANY of:
       - `surfaces` intersects `["data", "contract", "config", "auth", "crypto", "infra", "dependencies"]`
       - `oneWay.length > 0`
       - `zones?.red.length > 0`
       - `fileCount > 6` or `changedLines >= 400`
       - `loweredBar.length > 0`
     - `eligible: true` (exit `0`) only when every condition is proved clean.
   - Emits structured JSON `{ eligible, reasons, escalationCommand, scan }` so the workflow never improvises escalation criteria.
2. **Fast-track workflow (`skills/delivery/workflows/quick.md`, new):**
   - Gated by `step-gate.ts` (`mutation.guard` enforced; no frozen epic contract required because scope is one bounded single-PR task, and `change-land` is explicitly forbidden).
   - Steps:
     1. Confirm clean branch off default branch and write `.review/quick-<slug>/brief.md` (1–3 concrete Given/When/Then acceptance criteria + out-of-scope line).
     2. Run `characterize.ts` check on planned existing files; pin untested behaviour first if needed.
     3. Write tests first -> `test-gate.ts` red gate (unless `apply-mechanical-edit.ts` proves `script`).
     4. Implement -> green gate + lint + typecheck in parallel + `bar-guard.ts` (`ROAD-4`).
     5. Run `quick-gate.ts check`: exit `3` stops immediately and prints the exact full `/delivery` escalation command with preserved branch & brief.
     6. Run independent read-only `holdout-reviewer` on frontier model -> `review-route.ts`.
     7. On `approve`, push branch and open draft MR (if forge configured) or report ready local branch; NEVER auto-merge.
3. **Root-cause debug workflow (`skills/delivery/workflows/debug.md`, new):**
   - Read-only until operator explicitly hands off to `/delivery quick` or `/delivery triage`.
   - Enforces a structured hypothesis table: capture reproduction command + exact output, rank up to 3 hypotheses, run one discriminating read-only observation per hypothesis, record what disproved rejected hypotheses, and stop after 3 failed hypotheses with an evidence summary rather than thrashing.
4. **Constitution alignment (`SDLC-CONSTITUTION.md`):**
   - Explicitly document that fast-track `quick` preserves Commandments 2, 3, 5, 6, 7, 9, and 10 and is prohibited from `change-land`, sensitive surfaces, and red zones.

## Dependencies & Ordering

- Depends on `ROAD-4` (`bar-guard.ts`) and `ROAD-5` (`step-gate.ts`).
- Independently composable with `ROAD-3` (local `/code-review-max`) and `ROAD-8` (toolchain auto-detection).

## Test Seams

1. **Quick-gate boundary seam (`evaluateQuickGate` in `factory/scripts/quick-gate.ts`):**
   - *Catches:* Allowing clean `<= 6` files / `< 400` lines reversible diffs, refusing any sensitive surface (`auth`, `crypto`, `data`, `config`, `contract`, `infra`, `dependencies`), refusing `oneWay` signals, refusing `.delivery/zones` red zones, refusing `loweredBar` hits, and refusing `> 6` files or `>= 400` lines.
   - *Misses:* Qualitative judgment of whether a brief's acceptance criteria are good (covered by holdout reviewer).
2. **Conductor routing & skill quality seam (`next-action.test.ts`, `skill-quality.test.ts`, `workflow-contracts.test.ts`):**
   - *Catches:* Parsing `quick <task>` and `debug <symptom>`, refusing `quick` without enforced `mutation.guard`, and verifying numbered steps + error-recovery tables in `quick.md` and `debug.md`.

## Rejected Alternatives

- **Skipping holdout review or red gate in `/delivery quick`:** Rejected because cutting verification is what makes ad-hoc AI coding untrustworthy; speed comes from cutting multi-ticket ceremony and OpenSpec boilerplate, not quality gates.
- **Letting the LLM decide whether a diff is "small enough" for quick mode:** Rejected because models systematically underestimate risk; deterministic `quick-gate.ts` enforces hard boundaries fail closed.
