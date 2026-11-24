# Operator decisions for the LOCAL-1 execute stage

No human operator was available, so each question the skill would have asked
was decided from the ticket and the repository, taking the skill's
recommended or default option and never widening scope.

## 1. Model routing inventory (benchmark adaptation 4)

- Question: which exact models may this run dispatch?
- Answer: the benchmark fixes routing to the single running model, so
  `.delivery/routing/model-inventory.json` lists `kimi-k3` as the only model.
  Every tier (`standard`, `frontier`) resolves to it.

## 1a. Tier resolution with a single benchmark model

- Question: `scripts/model-catalogue.ts resolve standard
  .delivery/routing/model-inventory.json` exits 1 because its catalogue does
  not list `kimi-k3`, and the runtime calls a missing tier model a terminal
  capability failure.
- Answer: benchmark adaptation 4 fixes model routing: the running model is
  the model for every tier, so every tier a step resolves is treated as
  resolved to `kimi-k3`, and the work proceeds instead of stopping.

## 2. Characterization pinning with the reference page missing

- Question: `scripts/characterize.ts check` exited 3, pinning
  `src/ledgerlite/__init__.py` and `src/ledgerlite/errors.py` ("no test
  references it"), and the skill says to read `reference/characterization.md`
  and pin them. That page is absent from the installed runtime. What does
  "pin" mean here?
- Answer: write durable characterization tests that pin the two files'
  current public behaviour (error classes, messages, attributes, package
  exports) before the change's own tests are written. They pass on the
  current code and must keep passing after the additive change, so an
  accidental behaviour change in those files fails the suite. Committed as
  their own test commit before the test-writer dispatch.

## 3. Lint and typecheck gate commands for a Python repo with no linter configured

- Question: step 8 runs "lint" and "typecheck" gates but names no commands.
  The repository configures no linter. Its README documents only
  `python3 -m compileall -q src` as the static check. The environment's
  `ruff` 0.17.6 reports 26 pre-existing findings on the untouched tree (even
  with `--isolated`, so they come from that build's defaults), and fixing
  them would reformat nine files the approved change does not name.
- Answer: the lint gate is the repository's documented check,
  `python3 -m compileall -q src tests` (extended to `tests` because this
  change adds test files). The typecheck gate is `mypy src`, which is
  installed and green on the untouched tree. New code written by this change
  is additionally kept clean under the environment's `ruff` defaults as a
  supplementary check, without reformatting pre-existing files. The ruff
  situation is named under "What the checks do not prove".

## 4. Ticket status sync skipped by the provider

- `board-status.ts sync ... LOCAL-1 in-progress` exited 0 with outcome
  `skipped`: "This repository has no confirmed board map, so ticket status is
  left as it is." Per the skill, the skip is named here and the stage
  continues; no other status move is attempted.
