## 1. Tests

- [ ] 1.1 Prove Local working-tree snapshot captures staged, unstaged, and untracked files.
- [ ] 1.2 Prove Git range snapshot resolves exact commits and rejects option injection.
- [ ] 1.3 Prove Local diff touching an auth surface or red zone runs all four lenses.
- [ ] 1.4 Prove Local review stamp is rejected by forge MR readiness checks.

## 2. Implementation

- [ ] 2.1 Implement `factory/scripts/local-review.ts` and patch-input support in `factory/scripts/diff-scan.ts` and `factory/scripts/review-fanout.ts`.
- [ ] 2.2 Add `skills/code-review-max/reference/local-mode.md` and wire `--local` and `<base>..<head>` entry parsing into `skills/code-review-max/SKILL.md` within its size ceiling.
- [ ] 2.3 Verify stamp isolation in forge MR readiness tests and update `docs/workflow.md` and `skills/delivery/reference/help.md`.
