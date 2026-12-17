## 1. Tests

- [ ] 1.1 Prove Small reversible utility change passes quick-gate.
- [ ] 1.2 Prove Diff touching auth, config, dependencies, or a red zone auto-escalates.
- [ ] 1.3 Prove Diff exceeding contained size limits auto-escalates.
- [ ] 1.4 Prove `/delivery quick` stops closed without an enforced mutation guard.
- [ ] 1.5 Prove `/delivery debug` routes without requiring mutation guard or work-item init.

## 2. Implementation

- [ ] 2.1 Implement `factory/scripts/quick-gate.ts` reusing `diff-scan.ts` and `zone-map.ts`.
- [ ] 2.2 Author `skills/delivery/workflows/quick.md` and `skills/delivery/workflows/debug.md` (with numbered steps and error-recovery tables), and wire routing into `factory/scripts/next-action.ts`, `skills/delivery/SKILL.md`, `reference/help.md`, and `SDLC-CONSTITUTION.md`.
- [ ] 2.3 Add contract, trajectory, and skill-quality test coverage for both workflows.
