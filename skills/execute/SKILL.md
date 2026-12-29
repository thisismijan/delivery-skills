---
name: execute
description: Build an approved OpenSpec change test-first, pass holdout review, and open a draft MR. Use when the operator asks to build a change or types /execute, or the delivery conductor dispatches this stage. Not for a question about a change, spec, or review.
---

Resolve this SKILL.md to its real path and load the first existing runtime:
`../_factory/RUNTIME.md` (Cloud store), `../../factory/RUNTIME.md` (clone), or
`$DELIVERY_FACTORY_ROOT/RUNTIME.md`; export `FACTORY_ROOT` as it describes.
When a step names a subagent, follow `$FACTORY_ROOT/agents/<name>.md`, never a
cheaper substitute prompt. The SDLC constitution (`SDLC-CONSTITUTION.md` beside
the delivery skill) outranks this skill. Before any write, run the atomic stage gate (`"${FACTORY_ROOT}/runtime-manifest.json"`):
`delivery step execute --repo "$(git rev-parse --show-toplevel)" [--contract <run-contract.json>] --ticket <work-item-key>`
(fallback: `bun "${FACTORY_ROOT}/scripts/step-gate.ts" execute ...`).
Pass `--contract` if `.delivery/runs/<id>.run-contract.json` exists or
`continuous-delivery: yes` is set. Exit `3` pauses (`[paused: budget]`);
other non-zero exits stop (missing work-item config → `/delivery init`).
Add no scope outside the frozen plan.

**/execute** builds the approved change for `<work-item-key>` from the skill arguments. Take steps in sequence; gate exit codes decide, never your own reading.

## Hard rules for this stage

- **Tests first.** Write tests before implementation and prove they fail (red gate), unless `apply-mechanical-edit.ts` reports `apply` is `script`, when the existing suite plus green, lint, and typecheck is the proof. Never modify tests to make them pass. Never skip holdout.
- **No pressure bypass.** Time pressure never permits skipping the red gate (except a scripted mechanical-edit unit), the green gate, holdout review, or operator-owned action.
- **Review comes first, then the MR.** The holdout reviewer judges the **committed branch diff and the gate results**; **the MR opens only after it says `approve`**, and unreviewed, sent-back, rejected, or escalated work never gets one. **Open the change as soon as the first holdout review is satisfied, then check back on it**: the first `approve` opens the draft in the same step; never hold it back for extra local review rounds. Reviewers, people or automated, often comment only once a change is posted, and release readiness answers them in one `/address-comments` round before reporting it ready.
- **Gated writes only:** the branch commit and push, the post-approval change, and notes on it and the selected work item. **The factory NEVER merges, closes, or resolves threads.** It moves the ticket only forward, only through `board-status.ts sync`; humans own those and every other status change.
- **Fail closed:** a missing spec, several matching specs, a gate that never ran, or a gate still red once attempts run out means stop + escalate. Code that is not green never gets an MR.
- **Confirmed provider.** Never infer one.

## Steps, in order

1. **Locate the change.** Run
   `bun "${FACTORY_ROOT}/scripts/find-change.ts" <work-item-key> openspec/changes`.
   Non-zero exit (no match, or `ambiguous`) → **stop + escalate**. Otherwise `match` is `<changeName>` (also the branch) and `<changeDir>` is `openspec/changes/<changeName>`.

2. **Verify the spec, failing closed.** Run
   `bun "${FACTORY_ROOT}/scripts/verify-change.ts" <changeDir>`;
   any non-zero exit → stop + escalate.

2a. **Red zones.** Run
   `bun "${FACTORY_ROOT}/scripts/risk-zones.ts" check <repoRoot> <changeDir> [ledger]`
   with the run ledger if any (an auto worker's is beside its journal). Exit 3
   (unapproved red zone here or at step 9's `check-diff`) → **stop**, name the
   zones/paths; only a person's Approvals line naming `red-zone <changeName>`
   allows it (`continuous-delivery: yes` and invoking this command do not). Exit
   1 (unreadable map) → stop + escalate.

3. **Check out** the spec branch `<changeName>`, resolve `<repoRoot>` with `git rev-parse --show-toplevel`, and `mkdir -p` `<reviewDir>` (`<repoRoot>/.review/<changeName>`), gitignored scratch for append-only evidence, never committed. Move the ticket to `in-progress`:
   ```
   bun "${FACTORY_ROOT}/scripts/board-status.ts" sync "<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json" <work-item-key> in-progress
   ```
   A skipped sync prints its reason; name it in the stage summary and continue. A non-zero exit is a provider failure: report it in plain words and continue. Never retry it or move the ticket any other way.

3a. **Re-entry reconciliation.** On a resume or with prior state (an open
   change, `<reviewDir>` evidence, commits after the spec, a dirty worktree),
   read `reference/re-entry.md` and reconcile before any write. A failed forge
   lookup or unattributable state → stop + escalate; an open change at the
   branch head → stop successfully.

3b. **Scripted mechanical-edit first.** For a bounded rename, import-only, or
   format-only unit (see `$FACTORY_ROOT/reference/mechanical-edit.md`), follow
   **Before the test writer** in `reference/scripted-edit.md` first; when
   `apply` is `script`, continue at step 8.

3c. **Characterization pass.** Run
   `bun "${FACTORY_ROOT}/scripts/characterize.ts" check <repoRoot> <changeDir>`.
   Exit 0: no pass runs. Exit 3 lists
   `pinned` files, each with its reason (no test references it, or yellow
   zone): read **Characterization pass** in `reference/execution-edge-cases.md`
   and pin them before step 4.
   A failing characterization run stops + escalates. Exit 1 → stop.

4. **Write tests first.** Build the code map with
   `bun "${FACTORY_ROOT}/scripts/code-map.ts" "<repoRoot>" <changeDir> > "<reviewDir>/code-map.md"`
   (non-zero exit → stop + escalate), then the packet with
   `bun "${FACTORY_ROOT}/scripts/review-packet.ts" --ticket <work-item-file> --spec <changeDir> --context <reviewDir>/code-map.md --out <reviewDir>/test-packet.md`.
   When `<changeDir>/comprehension.md` exists, add `--context <changeDir>/comprehension.md` to this packet and to the implementer's packet in step 7.
   Dispatch the `test-writer` with the exact available model `standard`
   resolves to in `.delivery/routing/model-inventory.json` and the packet as
   its starting input. It writes tests, plus any not-implemented interface
   scaffold: **durable** tests, **skipping** point-in-time migration
   scenarios with a reason each ("Test durability" in `CONVENTIONS.md`). Capture its compact handoff verbatim to
   `<reviewDir>/test-writer-handoff.md` and its `Skipped` section, unrewritten,
   to `<reviewDir>/skips.md` (or `none`). The holdout reviewer gets only the
   skip artifact, never the worker's reasoning or handoff.

5. **Red gate (enforced).** When `.delivery/toolchain.json` has `detected: true`, build `<reviewDir>/red-command.json` via `bun "${FACTORY_ROOT}/scripts/toolchain-profile.ts" gate-command .delivery/toolchain.json red --paths <paths...> --out "<reviewDir>/red-command.json"`; else author it explicitly (argv array, never a shell string; cwd; every expected test path; timeout). Run and persist under an append-only name containing the test commit:
   ```
   bun "${FACTORY_ROOT}/scripts/test-gate.ts" "<reviewDir>/red-command.json" red --out "<reviewDir>/red-gate-<test-commit>.json"
   ```
   Only that exit code decides. Non-zero → follow `reference/red-gate.md`.

6. **Select the implementation model.** **Never re-judge complexity**; `/draft` already did. Read it with
   `bun "${FACTORY_ROOT}/scripts/change-meta.ts" read <changeDir>`
   and feed its `complexitySignal` (plus any `frontierJustification`) to:
   ```
   bun "${FACTORY_ROOT}/scripts/select-model.ts" implement <complexitySignal> "<frontierJustification from the meta>"
   ```
   When the meta read exits non-zero or the selection prints `opus`, read **Implementation model edge cases** in `reference/execution-edge-cases.md`; never guess. Map `sonnet` to `standard` and `opus` to `frontier`; the exact model that tier resolves to in `.delivery/routing/model-inventory.json` is the implementation worker.

   **Routing profiling.** Read `routingProfiling` from
   `bun "${FACTORY_ROOT}/scripts/config.ts"` (default `off`). Only when it is
   exactly `always`, follow **Implementation** in
   `$FACTORY_ROOT/reference/routing-profiling.md` around the implementer.
   Profiling never changes the live model or weakens a quality gate.
   Do not dispatch a catalogue fast model unless it is live. Its promotion
   rules and safety floors are in `$FACTORY_ROOT/reference/fast-models.md`.

7. **Implement to green.** Build its packet:
   `git diff <default-branch>...HEAD > <reviewDir>/implement-diff.patch`, then
   `bun "${FACTORY_ROOT}/scripts/review-packet.ts" --ticket <work-item-file> --spec openspec/changes/<changeName> --diff <reviewDir>/implement-diff.patch --evidence <red-gate-artifact> --context <reviewDir>/code-map.md --out <reviewDir>/implement-packet.md`.
   Rebuild it before every fix dispatch, with the failing gate artifact or the
   review findings as evidence.
   If this dispatch is a bounded rename, import-only, or format-only unit,
   follow **Before an implementer dispatch** in `reference/scripted-edit.md`.
   When `apply` is `script`, do not dispatch the `implementer`; record the skip
   as that section says and continue at the green gates (step 8).
   Otherwise dispatch the `implementer` with the packet as its starting input
   and the exact model from step 6, overriding the prompt's static model (a
   host that cannot override it uses `implementer-opus` only for the semantic
   frontier case).    Capture its compact handoff verbatim to
   `<reviewDir>/implementer-handoff.md` (audit and summary input only: never
   pass it, the implementer's plan, or implementation reasoning to the holdout
   reviewer).

8. **Green gates.** Before every test or source commit, format that commit's
   files in fix mode (for example `biome check --write`), so formatting is never
   a commit of its own. When lint fails only on formatting, format, amend that
   unpushed source commit, and re-run gates. Fixes that change spec behaviour
   update `<changeDir>` in the same commit. Build
   `<reviewDir>/green-command.json` via `toolchain-profile.ts gate-command` (`green --paths <paths...>`) when `.delivery/toolchain.json` exists (else author argv, cwd, expected test paths), using its `lintArgv`/`typecheckArgv` when present. Run
   the full green gate, lint, and typecheck **in parallel**, persist each
   result under an append-only name containing the source commit, and wait for
   all three:
   ```
   bun "${FACTORY_ROOT}/scripts/test-gate.ts" "<reviewDir>/green-command.json" green --out "<reviewDir>/green-gate-<source-commit>.json"
   ```
   If any fails, re-run
   `bun "${FACTORY_ROOT}/scripts/select-model.ts" implement <complexitySignal> "<frontierJustification>" --fix-attempt <k>`
   with `<k>` raised by one from the previous implementer dispatch (first
   repair is attempt 2), map `sonnet` → `standard` and `opus` → `frontier`,
   and dispatch the `implementer` again to fix the source (not the tests).
   From `MODEL_ESCALATE_AFTER_FIX_ATTEMPTS` (default 2) that selection prints
   `opus`. Loop a small bounded number of times (the formal ceiling is N6),
   then **stop + escalate**.

   When the implementer's handoff lists a failing test under **Test contradicts spec**, do not dispatch the implementer for that test; read **A test that contradicts the spec** in `reference/execution-edge-cases.md`. A second contradiction on the same test stops and escalates.

   **Premise checkpoint:** after **two failures that share the same
   assumption**, **state the premise** and run **one discriminating observation**
   that could disprove it. There is **no third fix** before this check. If the
   observation does not identify a defensible next action within
   `maxFixAttempts`, stop and escalate.

   **Held-out samples.** When `design.md` records held-out samples under
   `.review/<changeName>/held-out-samples/`, read **Held-out samples** in
   `reference/execution-edge-cases.md` once the green gate passes.

9. **Reconcile implementation state without another model call.** Check the diff
   against `specs/` and `tasks.md` using the implementer's handoff and passing
   gate artifacts; mark only proven items done. Do not dispatch the implementer
   or another subagent for this bookkeeping step. Missing or ambiguous proof
   stays unchecked and escalates.

   Then check plan drift:
   ```
   bun "${FACTORY_ROOT}/scripts/plan-drift.ts" <changeDir> <default-branch> HEAD > "<reviewDir>/plan-drift.json"
   ```
   Non-zero exit → stop + escalate. Drift does not stop the run: pass
   `plan-drift.json` to holdout review, and name every unplanned file and size
   overrun under "What the checks do not prove".
   Run `bun "${FACTORY_ROOT}/scripts/risk-zones.ts" check-diff <repoRoot> <changeDir> <default-branch> HEAD [ledger]`
   (same ledger as 2a): exit 3 (unapproved red zone) → **stop** and name paths;
   exit 1 → stop + escalate.
   Run `bun "${FACTORY_ROOT}/scripts/bar-guard.ts" <repoRoot> <changeDir> <default-branch> HEAD --out "<reviewDir>/bar-guard.json"`:
   exit 3 → read **Lowered-bar guard failure** in
   `reference/execution-edge-cases.md`; exit 1 → stop + escalate.

9a. **Runtime verification.** On `User-facing` or `Contract` changes, follow
   `reference/runtime-verify.md` to record `<reviewDir>/runtime-verify.json`.

10. **Holdout review (before any MR exists).** The reviewer is read-only: `git diff <default-branch>...HEAD > <reviewDir>/diff.patch`. When default-branch `.agents/skills/{design-principles,project-goals}/SKILL.md` exist, write `bun "${FACTORY_ROOT}/scripts/project-skills.ts" format-default "<repoRoot>" --head HEAD > "<reviewDir>/project-skills.md"` and pass it via `--context`. Build its packet with every red, green, lint, and typecheck artifact from steps 5 and 8, `plan-drift.json`, and any `runtime-verify.json` as evidence: `bun "${FACTORY_ROOT}/scripts/review-packet.ts" --ticket <work-item-file> --spec openspec/changes/<changeName> --diff <reviewDir>/diff.patch --evidence <artifact>... --out <reviewDir>/review-packet.md`. Do NOT re-run gates or roll back implementation to reconstruct evidence. `bun "${FACTORY_ROOT}/scripts/select-model.ts" review` prints `opus`; resolve the exact `frontier` model. When `routingProfiling` is exactly `always`, follow **Holdout review** in `$FACTORY_ROOT/reference/routing-profiling.md`. Regardless of this setting, dispatch the `holdout-reviewer` with that model, the packet, and **only** the work item, `<changeDir>`, diff, test files, gate-result files, and **skip report** (`<reviewDir>/skips.md`). **Never pass implementer reasoning or prior chatter.** It returns `ReviewVerdict` JSON. **No MR is opened yet.**

11. **Let the script route the verdict.**
    ```
    bun "${FACTORY_ROOT}/scripts/review-route.ts" "<reviewDir>/holdout-verdict.json" <attempt> <maxAttempts>
    ```
    `maxAttempts` is the `maxFixAttempts` value `bun "${FACTORY_ROOT}/scripts/config.ts"` prints (2 unless configured); `attempt` starts at 1 and rises by one per fix loop. Non-zero exit (a malformed verdict) → **stop + escalate**. Otherwise act on `action`:
    - **`approve`** → **open a draft change now**. Push the branch (`git push -u origin <changeName>`) and **build the title, which always opens with the work-item reference** (Rule 3):
      ```
      bun "${FACTORY_ROOT}/scripts/mr-title.ts" <work-item-key> "<ticket summary>"
      ```
      Write the description in plain human prose (no field-name dumps or em dashes; see `CONVENTIONS.md`): `Closes`, the spec link, a short paragraph on what the change does and how, and any frontier justification. Surface every material `Skipped`, `Not checked`, or `Residual risks` item from both compact handoffs in plain language, never as internal headings, raw worker output, or reasoning. Note each `<reviewDir>/skips.md` scenario as verified but deliberately untested because it only describes the migration moment. Never drop skips or unresolved risks silently. Cite only persisted gate artifacts, never a worker's claimed result. End with:
      - `### Decisions made for you`: every choice the approved spec did not make, from both handoffs' **Decisions**, each with why in plain words (a default, an edge case's behaviour, a clash between requirements, a scope cut). `None.` only when both handoffs report none.
      - `### What the checks do not prove`: what the tests fake or stub (a service, the network, the clock), behaviour no test exercises (every **Not checked** item and skipped scenario), and any rule tested only against the sample data it was written from. Never `None`.

      Write `<reviewDir>/create-input.json` for a draft change from `<changeName>` to `<default-branch>` (see `forge-provider.ts --help create` for input shape) and check it:
      ```
      bun "${FACTORY_ROOT}/scripts/change-description.ts" check "<reviewDir>/create-input.json"
      ```
      Non-zero exit → rewrite the description to answer each problem it prints, then check again. Never create the change without a passing check. Then run `bun "${FACTORY_ROOT}/scripts/change-publication.ts" reconcile "<reviewDir>/reconcile-input.json"` (`reference/re-entry.md` gives its input and the `update` steps); `escalate` stops. Create the draft change only on `create`; it always squashes its commits on merge:
      ```
      bun "${FACTORY_ROOT}/scripts/forge-provider.ts" create "<reviewDir>/create-input.json"
      ```
      Non-zero exit → **stop + escalate**. Record the returned change `ref`. Move the ticket with `bun "${FACTORY_ROOT}/scripts/board-status.ts" sync "<repoRoot>" "${FACTORY_ROOT}/runtime-manifest.json" <work-item-key> in-review` under the same skip and failure rule; Stage 3 review, not execute, marks it ready. Render the holdout outcome with `bun "${FACTORY_ROOT}/scripts/review-summary.ts" '<verdict-json>'` (Rule 2: never paste raw verdict fields). Post it, with the change URL, saying the review passed and a human merges, as a change note **and** one selected-provider note (via `scripts/audit.ts`), the latter only through `work-item-provider.ts note <note.json>`. For the change note, write its body under `.review/` and `<reviewDir>/note-input.json` (see `forge-provider.ts --help note`), then:
      ```
      bun "${FACTORY_ROOT}/scripts/forge-provider.ts" note "<reviewDir>/note-input.json"
      ```
      Never bypass it with a provider-native helper or raw forge API. It checks the body first; a refused body is a terminal stop. **STOP at APPROVED.** Never run `/openspec-archive`; it belongs after the human's merge.
    - **`fix`** or **`escalate`** → read **Verdict routes other than approve** in `reference/execution-edge-cases.md`. Neither opens an MR; `escalate` pushes the branch, posts the reason, and stops (NEEDS_HUMAN).