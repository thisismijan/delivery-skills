## 1. Tests

- [ ] 1.1 Prove Operator runs `delivery doctor` and `delivery version` without exporting `FACTORY_ROOT`.
- [ ] 1.2 Prove Healthy mutating stage returns complete transition state in one call.
- [ ] 1.3 Prove Any failed preflight or contract check stops closed with zero side effects.
- [ ] 1.4 Prove Enforced budget ceiling pause returns distinct pause exit code.
- [ ] 1.5 Prove Cold-start ceiling drops and all skill checks remain green.

## 2. Implementation

- [ ] 2.1 Implement `factory/scripts/step-gate.ts` and `factory/bin/delivery.ts`, and wire shim installation into `install.sh`.
- [ ] 2.2 Extract `factory/lib/sessions/` modules out of `factory/scripts/sessions.ts` while preserving the CLI surface.
- [ ] 2.3 Update `factory/RUNTIME.md`, `skills/delivery/SKILL.md`, `workflows/auto.md`, `skills/draft/SKILL.md`, and `skills/execute/SKILL.md` to use `delivery step`, and lower `factory/skill-size-ceilings.json`.
