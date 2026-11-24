# Operator decisions (draft stage, LOCAL-1)

1. Question: Which model id goes in the model inventory, and how is a tier resolved?
   Answer: Recorded `claude-sonnet-5-5-high` as the only model. The catalogue lists no live standard or frontier model matching it, so `model-catalogue.ts resolve` reports none. Treated every tier as resolved to this model, as the benchmark adaptation says.

2. Question: Approve the test seams (step 5a)?
   Answer: Approved one seam: the public `Invoice.is_overdue(on)` method, tested in `tests/test_invoice.py` with the existing `ledger` and `issued` fixtures. It is the existing public seam the ticket names, needs no fake, and covers every acceptance criterion. Recorded in `design.md`.

3. Question: Dispatch the ticket assessor and feasibility analyst?
   Answer: No. The structure and feasibility scans set `skipAssessor` and `skipAnalyst` to true, so their scripted verdicts were used and both skips were recorded. Complexity signal is `medium`, copied unchanged from the scripted verdict.

4. Question: Approach challenger, explain-back reader and first-pass readiness reviewer (no subagents on this host).
   Answer: Played each role myself from its prompt, using only the change files and the named paths, and routed each verdict through `draft-route.ts`. Verdicts: sound, understood, ready.

5. Question: Board move to ready.
   Answer: Ran the sync as the skill says. It was skipped because the repository has no confirmed board map; ticket status was left as it was.

6. Question: `openspec/config.yaml` was created by `openspec new change` because no OpenSpec root existed. Keep it?
   Answer: Kept and committed it with the change folder, since the change needs an OpenSpec root.

# Operator decisions (build stage, LOCAL-1)

7. Question: Which commands are the lint and typecheck gates? The repository configures neither.
   Answer: Installed ruff and mypy into `/tmp/dbench/runs/claude-sonnet-5-5-high/python-easy/tools` (outside the repository, nothing added to it). Lint is `ruff check --isolated --select E4,E7,E9,F src tests` (the classic default rule set, since the repository has no lint configuration and the newer default rules flag 26 findings in code the change does not touch). Typecheck is `mypy src`. Both passed. No formatter is configured, so none was run.

8. Question: The first green gate run reported "left out an expected test file" because quiet pytest output does not name test files.
   Answer: Changed only the gate command to `pytest -v` so the output names each file; no test or source changed. Kept the first report as `green-gate-1806753-unverified-output.json` and passed both reports to the reviewer.

9. Question: Characterization, mechanical-edit and held-out-sample steps.
   Answer: None applied. The characterization check pinned no files, the change adds a new method so it is not a mechanical edit, and the design records no held-out samples.

10. Question: Board move to in-progress.
    Answer: Ran the sync as the skill says. It was skipped because the repository has no confirmed board map.

11. Question: Complexity signal medium selects the implementation model.
    Answer: `select-model.ts` printed `sonnet` (standard tier), which resolves to the one available model.
