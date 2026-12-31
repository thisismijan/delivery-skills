# Pre-MR runtime verification

This applies at step 9a of `/execute`, after `bar-guard.ts` passes and before
holdout review (step 10), when the change touches `User-facing` or `Contract`
surfaces. Documentation-only and internal-only changes that declare neither
surface skip this step cleanly.

## 1. Check surfaces and discover the recipe

Run both commands read-only:

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" discover "<repoRoot>"
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" check "<repoRoot>" --change "<changeName>" --change-dir "<changeDir>"
```

- When `shouldRun` is `false`, do not run a runtime recipe; continue directly to
  holdout review (step 10).
- When `shouldRun` is `true` and `discovery.found` is `false`, record a skipped
  artifact so release readiness states the gap explicitly under
  `What the checks do not prove`:

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" record "<repoRoot>" \
  --change "<changeName>" --head "$(git rev-parse HEAD)" \
  --recipe null --happy-path false --failure-case false \
  --status skipped --reason "no runtime verification recipe found" --output ""
```

  Then continue to step 10.

## 1a. Generate and check a recipe (setup, or when none is found)

`scaffold` interviews the repository instead of copying a static template. It
reads `package.json` (scripts, bins, framework dependencies), `Makefile`,
`pyproject.toml`, `Cargo.toml`, `go.mod`, `README.md`, and the `src/`, `app/`,
`routes/`, and `commands/` entrypoints, then writes a recipe whose commands all
come from what it found:

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" scaffold "<repoRoot>" [--app-kind <cli|web|api|service>] [--force]
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" doctor "<repoRoot>"
```

- The recipe carries no placeholder tokens. The exported `findPlaceholders`
  validator (angle-bracket tokens, `TODO`, `TBD`, `FIXME`, `REPLACE_ME`,
  `CHANGE_ME`, `{{...}}`) runs on every generated file and `scaffold` refuses
  to write when it finds one. When no launch command can be detected, the
  recipe says so in plain words and `doctor` fails closed.
- Launch to usable state: install step, launch command, and a readiness probe
  that proves the app is usable (HTTP `200`, a live process with output, or a
  help command that exits `0`), not merely started.
- Feature map: `.delivery/verify/features/README.md` plus one file per
  user-visible feature (beside the recipe as `<recipe-name>/features/`, or
  `features/` next to a `SKILL.md` recipe). Each file covers Sub-features, How
  to get to it (user POV), Driving it with the harness, Observable end state,
  and Gotchas. A proof that drives one convenient entry point is incomplete
  when the map lists others. Never weaken a journey to make it pass; put the
  reason under Gotchas.
- `scaffold` still refuses to overwrite any existing target (recipe or feature
  file) without `--force`, refuses symlinked paths, path traversal, and the
  filesystem root, and never changes the discovery priority order.

`doctor` is strictly read-only (existence, content, path, and `PATH` lookups;
it never runs the recipe, never executes a recipe command, and never writes or
deletes anything, `.review/` evidence included). It prints JSON
`{ ok, recipePath, appKind, checks, problems }` and exits `0` when healthy,
`1` when any check fails. Checks: recipe found, app kind declared, required
sections present (including Self-proof and Evidence survives cleanup), a
concrete launch command, launch scripts and files that exist, each
`Requires on PATH` command on `PATH`, a complete feature map with working
links, and zero placeholders in the recipe and the map. Run it before step 2
and whenever a run behaves oddly.

## 2. Run the discovered recipe

Discovery checks recipes in strict host-neutral priority order:
1. `.delivery/verify.md` (host-neutral canonical contract)
2. `.agents/skills/verify/SKILL.md` (shared agent verify recipe)
3. Existing host-local verify skills discovered automatically without coupling
4. `scripts/verify.sh` or `scripts/check.sh` (fallback runnable scripts)

Follow the discovered recipe completely:
- **Boot / Start**: start the application or entrypoint locally (use an
  ephemeral port when starting a server).
- **Happy path**: run the real user flow or contract call touched by the change
  and verify the expected response or output.
- **Expected failure case**: exercise an invalid input, bad flag, or error path
  and verify clean, deterministic failure handling.
- **Cleanup**: stop any background process started during verification and
  remove temporary scratch state before leaving this step.

Capture combined command output to a temporary file under `<reviewDir>` (never
committed).

## 3. Record bounded evidence for holdout review

Persist the scrubbed, bounded (`<= 8 KiB`) evidence artifact at
`<reviewDir>/runtime-verify.json`:

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" record "<repoRoot>" \
  --change "<changeName>" --head "$(git rev-parse HEAD)" \
  --recipe "<discovered-recipe-path>" \
  --happy-path <true|false> --failure-case <true|false> \
  --status <passed|failed> --output-file "<reviewDir>/runtime-verify.raw.log"
```

- Attach `<reviewDir>/runtime-verify.json` with `--evidence` when building
  `<reviewDir>/review-packet.md` in step 10.
- If `status` is `failed`, count the failure against the `maxFixAttempts` repair
  budget, rebuild the implementer's packet with `<reviewDir>/runtime-verify.json`
  as evidence, dispatch the `implementer` to fix the source, and re-run green
  gates (step 8) and runtime verification (step 9a). When the repair budget is
  exhausted, stop and escalate (NEEDS_HUMAN) before holdout review.

## 4. Self-proof and evidence that survives cleanup

A recipe that was never executed is a draft. Before relying on a generated
recipe, run it end to end once: `doctor`, launch, drive at least one journey
from the feature map, capture evidence under `<reviewDir>`, run Cleanup, then
confirm the evidence is still there. Fix what fails and re-run Cleanup after
every failed attempt so no process or port is stranded.

Cleanup removes only what the run created (the process it started, by its own
pid, and its scratch directory). Evidence lives under `<reviewDir>`, scratch
state in a separate temporary directory, so deleting test data or stopping a
server never deletes recorded evidence. After Cleanup, assert each evidence file
is present and non-empty before claiming it survived.

Record the proof with the optional fields below. Artifacts without them stay
valid, so older recorded evidence keeps passing `check`:

```sh
bun "${FACTORY_ROOT}/scripts/runtime-verify.ts" record "<repoRoot>" \
  --change "<changeName>" --head "$(git rev-parse HEAD)" \
  --recipe "<discovered-recipe-path>" --happy-path true --failure-case true \
  --self-proof true --evidence-preserved true --features "<feature-slug>,<feature-slug>" \
  --status passed --output-file "<reviewDir>/runtime-verify.raw.log"
```

- `selfProofPassed` needs both paths passing and at least one entry in
  `featuresChecked`.
- `evidencePreservedAfterCleanup=true` needs non-empty recorded output.
- A `passed` artifact cannot record either flag as `false`.
- `check --require-self-proof` exits `1` unless the artifact at the pinned head
  records both flags as `true`.
- The readiness snippet keeps its usual wording and appends the proof facts
  only when the artifact carries them.

`runtime-verify.ts` never executes the shell commands written in a recipe; the
agent follows the recipe and records the outcome.

## 5. Keep the recipe honest

When source changes after a recipe was proven, or a live check starts failing,
follow `runtime-verify-upkeep.md`: scan drift per feature, run live checks
serially, and triage each finding as doc drift, harness gap, or product
regression without ever rewriting expectations to hide a regression.
