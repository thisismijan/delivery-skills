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
