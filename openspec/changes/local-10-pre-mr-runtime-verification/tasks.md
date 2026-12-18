## 1. Tests

- [x] 1.1 Write unit and CLI tests in `factory/scripts/runtime-verify.test.ts` covering discovery priority order (`.delivery/verify.md` > `.agents/skills/verify/SKILL.md` > `.cursor/.claude` host skills > `scripts/verify.sh` / `scripts/check.sh` > `none`), symlink/traversal fail-closed behavior, scaffolding for all app kinds (`cli`, `web`, `api`, `service`) with overwrite refusal unless `--force`, surface gating (`User-facing`/`Contract` vs doc-only/internal-only and negated out-of-scope prose), secret scrubbing and 8 KiB output bounding, strict artifact schema validation, stale-head detection, and readiness brief snippet formatting (`Verified` vs `"What the checks do not prove"`).
- [x] 1.2 Add unit and CLI tests in `factory/scripts/delivery-init.test.ts` covering detection of existing verify recipes during init and explicit opt-in scaffolding via `--scaffold-verify`.
- [x] 1.3 Add workflow contract tests in `skills/delivery/checks/runtime-verify-specs.test.ts` verifying runtime verification integration in `setup.md`, `skills/execute/SKILL.md` + `skills/execute/reference/runtime-verify.md`, and `release-readiness.md` within existing size ceilings and generic boundaries.

## 2. Implementation

- [x] 2.1 Implement `factory/scripts/runtime-verify.ts` with `discover`, `scaffold`, `shouldRun`, `record`, `check`, and readiness brief formatting (library + CLI).
- [x] 2.2 Wire verify discovery and `--scaffold-verify` opt-in into `factory/scripts/delivery-init.ts` and `skills/delivery/workflows/setup.md` within existing size ceilings.
- [x] 2.3 Wire pre-MR runtime verification into `skills/execute/SKILL.md`, `skills/execute/reference/runtime-verify.md`, and `skills/delivery/workflows/release-readiness.md` within existing size ceilings and generic-boundary constraints.
- [x] 2.4 Run full local verification (`bun run check`, targeted `bun test`, `bun run test:skills`, `skill-size.ts check`, `skill-quality.ts check`, `verify-change.ts`, and `plan-drift.ts`).
