# Tasks

## 1. Worker result bounds

- [x] 1.1 Add the advisory return envelope helper and size caps in `factory/scripts/` (summary ≤ 2 KiB, JSON ≤ 8 KiB, required `evidencePaths` when `truncated`) and verify unit tests accept fitting envelopes and fail closed on oversized or truncated-without-paths returns
- [x] 1.2 Document the envelope in `skills/delivery/reference/orchestration.md` and the fan-out brief, and verify `workflow-contracts.test.ts` (or the orchestration contract check) asserts the bound wording

## 2. Papercut reporting

- [x] 2.1 Implement `papercut.ts` (file, list, group) under the run state root with the required schema and append-only ids, and verify unit tests cover create, list/group by `scriptOrSkill`, clobber refusal, and that nothing is written beside the installed skill
- [x] 2.2 Wire the "recovery once, then papercut before second blind retry" step into the allowlisted critical workflows and verify `delivery-specs.test.ts` / workflow contracts require that papercut call site and forbid tracker/forge creates from filing alone
- [x] 2.3 Point operator docs (`docs/troubleshooting.md` or reference) at papercuts and verify the docs contract test names the store path and the no-auto-ticket rule

## 3. Stage skill quality

- [x] 3.1 Implement `skill-quality.ts check` for numbered soft-verified steps and error-recovery tables (reject bare "try again"), with an explicit allowlist, and verify unit tests pass a golden workflow and fail planted missing-verify and try-again fixtures
- [x] 3.2 Add recovery tables and soft verifies to every allowlisted workflow until the check passes, and verify the delivery contract suite invokes the check for the full allowlist
- [x] 3.3 Record the allowlist and check invocation in `factory/CONVENTIONS.md` and verify the conventions/docs contract still points at the real script path

## 4. Pipeline diagnosis offload

- [x] 4.1 Dispatch a standard-tier read-only diagnosis worker from `pipeline-monitoring.md` on failed exact-revision pipelines only, passing evidence paths and requiring the bounded envelope, and verify workflow-contract tests assert no raw log paste, no diagnosis on running pipelines, and `pipeline-route` remains authoritative
- [x] 4.2 State in cost-efficient-routing / orchestration wording that diagnosis offload ignores `routingProfiling` and never replaces frontier holdout, and verify contract tests cover profiling-off still diagnoses and holdout stays frontier
- [x] 4.3 Add unit or scripted tests for malformed/oversized diagnosis returns failing closed with no retry, and verify they pass

## 5. Conductor bootstrap facts

- [x] 5.1 Implement `conductor-bootstrap.ts` that composes next-action, spend snapshot (null when budget off), and contract path/hash, and verify unit tests cover active run, budget-off null spend, and non-zero fail-closed when a helper fails
- [x] 5.2 Call bootstrap once after ledger reconcile in the conductor / auto Phase 1 path before the next mutating stage, and verify workflow-contracts assert that call site and stop-on-nonzero behaviour
- [x] 5.3 Document the bootstrap command for operators and verify the docs contract names it beside other Phase 1 scripts

## 6. Stage trajectory eval

- [x] 6.1 Add trajectory fixtures for freeze-before-mutate, spend-before-fan-out, holdout-before-publish, and land-through-gate, plus `trajectory-check.ts`, and verify unit tests pass complete synthetic traces and fail a missing spend-before-fan-out step
- [x] 6.2 Hook the checker into the delivery contract suite and cross-check fixtures against workflow-mandated script names, and verify a planted workflow/fixture mismatch fails the suite
- [x] 6.3 Document that trajectory is CI-only (does not block live runs) and verify that statement appears in docs or CONVENTIONS and is contract-tested

## 7. Ablation and improve intake

- [x] 7.1 Extend paired evaluation to accept an optional ablation arm with the same run counts and hard gates, and verify unit tests cover two-arm compatibility, three-arm Critical miss failure, tie-within-margin preference, and weaker ablation not preferred
- [x] 7.2 Extend improve preparation to seed candidates from grouped papercuts (threshold or severity `bug`) and to record ablation removals in the manifest, and verify tests show live skill unchanged until apply and manifests list removed sections
- [x] 7.3 Update `improve.md` / paired-eval docs for papercut seeding and ablation, and verify workflow-contracts or docs tests name both

## 8. Retro papercut summary

- [x] 8.1 Teach the retro cost-review path to print papercut counts and top `scriptOrSkill` groups without inventing tokens, and verify unit/contract tests cover present summaries and the no-papercuts one-liner

## 9. Integration guard

- [x] 9.1 Run the focused suites for bounds, papercut, skill-quality, pipeline-monitoring contracts, bootstrap, trajectory, paired-evaluation, improve, and retro; fix any wording or coverage gaps so every scenario in this change's specs holds together

## Workflow follow-up

- Draft, implement, and review through `/delivery` (or `/opsx:apply`) when ready; archive after the project's review requirements are satisfied.
- Prefer shipping groups 1–4 before 5–8 if the work is split across merge requests; group 1 must precede group 4.
